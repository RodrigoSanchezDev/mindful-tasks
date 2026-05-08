import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, FlatList, ScrollView,
  StyleSheet, KeyboardAvoidingView, Platform, Animated, Modal,
  Dimensions, Alert, PanResponder, StatusBar as RNStatusBar, Image,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import * as Notifications from 'expo-notifications';
import DateTimePicker, { DateTimePickerEvent } from '@react-native-community/datetimepicker';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';

const { width: W, height: H } = Dimensions.get('window');
// Responsive scale: base = iPhone SE (375×667). Clamp so very large screens don't go huge.
const scale   = Math.min(W / 375, 1.25);
const vscale  = Math.min(H / 667, 1.25);
function rs(size: number) { return Math.round(size * scale); }   // horizontal responsive
function rvs(size: number) { return Math.round(size * vscale); } // vertical responsive
// Status bar height used for responsive banner paddingTop
const STATUS_H = Platform.OS === 'ios' ? (H >= 812 ? 44 : 20) : (RNStatusBar.currentHeight ?? 24);
const NAV_SAFE_EXTRA = Platform.OS === 'ios' ? 26 : 12;  // safe area bottom
const NAV_CARD_H     = 64;    // pill card height
const NAV_CR         = 28;    // active circle radius
const NAV_CARD_MB    = NAV_SAFE_EXTRA + 10;   // card bottom margin
// Total nav height = card margin + card height + circle radius above card
const NAV_TOTAL_H    = NAV_CARD_MB + NAV_CARD_H + NAV_CR;
const KEY          = '@tasks_v4';
const PROFILE_KEY  = '@profile_v1';

// ─── Profile ──────────────────────────────────────────────────────────────────
interface Profile { name: string; photoUri: string | null; }
const DEFAULT_PROFILE: Profile = { name: '', photoUri: null };

// ─── Notifications setup ─────────────────────────────────────────────────────
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true, shouldPlaySound: true, shouldSetBadge: true, shouldShowBanner: true, shouldShowList: true,
  }),
});

// Android requires a notification channel to be registered before scheduling
if (Platform.OS === 'android') {
  Notifications.setNotificationChannelAsync('default', {
    name: 'Recordatorios',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
    lightColor: '#6C63FF',
    // sound omitted → AndroidImportance.HIGH uses device default sound automatically
  });
}

async function requestNotifPerms() {
  const { status } = await Notifications.requestPermissionsAsync({
    ios: { allowAlert: true, allowBadge: true, allowSound: true },
  });
  return status === 'granted';
}

async function scheduleTaskNotif(task: Task): Promise<string | null> {
  if (!task.dueDate) return null;
  const granted = await requestNotifPerms();
  if (!granted) return null;
  const triggerDate = new Date(task.dueDate);
  if (triggerDate.getTime() <= Date.now()) return null;
  const notifId = await Notifications.scheduleNotificationAsync({
    content: {
      title: 'Mindful Tasks · Recordatorio',
      body: task.text,
      data: { taskId: task.id },
      sound: 'default',
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: triggerDate,
      channelId: 'default',
    },
  });
  return notifId;
}

async function cancelTaskNotif(taskIdOrNotifId: string, directNotifId?: string) {
  // Fast path: if we have the notification identifier stored on the task, use it directly
  if (directNotifId) {
    await Notifications.cancelScheduledNotificationAsync(directNotifId).catch(() => {});
    return;
  }
  // Fallback: scan all scheduled notifications by taskId in data
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  for (const n of scheduled) {
    if (n.content.data?.taskId === taskIdOrNotifId) {
      await Notifications.cancelScheduledNotificationAsync(n.identifier).catch(() => {});
    }
  }
}

// ─── Focus progress live notification ────────────────────────────────────────
const FOCUS_NOTIF_ID = 'focus-active-progress';

async function postFocusProgressNotif(taskText: string, timeLeft: number, duration: number) {
  const pct  = Math.round(((duration - timeLeft) / duration) * 100);
  const mins = Math.floor(timeLeft / 60);
  const secs = timeLeft % 60;
  const timeStr = `${mins}:${secs.toString().padStart(2, '0')}`;
  // Dismiss existing displayed notification before posting replacement
  await Notifications.dismissNotificationAsync(FOCUS_NOTIF_ID).catch(() => {});
  await Notifications.scheduleNotificationAsync({
    identifier: FOCUS_NOTIF_ID,
    content: {
      title: `⏱ En foco · ${pct}% completado`,
      body: `${taskText}  ·  ${timeStr} restantes`,
      data:  { type: 'focus-progress' },
      sound: false, // no sound on progress updates — only task reminders should sound
    },
    trigger: null,
  });
}

async function cancelFocusProgressNotif() {
  await Notifications.dismissNotificationAsync(FOCUS_NOTIF_ID).catch(() => {});
  await Notifications.cancelScheduledNotificationAsync(FOCUS_NOTIF_ID).catch(() => {});
}

// ─── Types ────────────────────────────────────────────────────────────────────
type Tab       = 'tasks' | 'calendar' | 'stats' | 'notifs';
type FilterTab = 'today' | 'tomorrow' | 'past';
type CatKey    = 'trabajo' | 'personal' | 'salud' | 'compras' | 'estudio';

interface TaskRepeat { days: number[]; endDate?: number; } // days: 0=Sun … 6=Sat
interface Task {
  id: string; text: string; completed: boolean; createdAt: number;
  category: CatKey; dueDate?: number; notifId?: string; repeat?: TaskRepeat; repeatGroupId?: string;
}

// ─── Category config with gradients (matching image style) ───────────────────
const CATS: Record<CatKey, { label: string; icon: keyof typeof Ionicons.glyphMap; grad: [string, string]; taskCount?: number }> = {
  trabajo:  { label: 'Trabajo',  icon: 'briefcase',       grad: ['#6C63FF', '#9B59B6'] },
  personal: { label: 'Personal', icon: 'person',           grad: ['#F953C6', '#B91D73'] },
  salud:    { label: 'Salud',    icon: 'heart',            grad: ['#4FACFE', '#00F2FE'] },
  compras:  { label: 'Compras',  icon: 'bag',              grad: ['#43E97B', '#38F9D7'] },
  estudio:  { label: 'Estudio',  icon: 'school',           grad: ['#FA709A', '#FEE140'] },
};

// ─── Calendar helpers ─────────────────────────────────────────────────────────
const MONTHS_ES = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
const DAYS_ES   = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];

function daysInMonth(year: number, month: number) { return new Date(year, month + 1, 0).getDate(); }
function firstDayOfMonth(year: number, month: number) { return new Date(year, month, 1).getDay(); }

function startOfDay(d: Date) { const x = new Date(d); x.setHours(0,0,0,0); return x; }
function isSameDay(a: Date, b: Date) { return startOfDay(a).getTime() === startOfDay(b).getTime(); }
function taskDate(t: Task) { return t.dueDate ? new Date(t.dueDate) : new Date(t.createdAt); }

// ─── Weather helpers ──────────────────────────────────────────────────────────
interface WeatherInfo { temp: number; icon: keyof typeof Ionicons.glyphMap; label: string; }
function weatherFromCode(code: number): { icon: keyof typeof Ionicons.glyphMap; label: string } {
  if (code === 0)              return { icon: 'sunny',        label: 'Despejado' };
  if (code <= 3)               return { icon: 'partly-sunny', label: 'Nublado parcial' };
  if (code <= 48)              return { icon: 'cloud',         label: 'Nublado' };
  if (code <= 67)              return { icon: 'rainy',         label: 'Lluvia' };
  if (code <= 77)              return { icon: 'snow',          label: 'Nieve' };
  if (code <= 82)              return { icon: 'rainy',         label: 'Aguacero' };
  return                              { icon: 'thunderstorm',  label: 'Tormenta' };
}
async function fetchWeather(): Promise<WeatherInfo | null> {
  try {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') return null;
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low });
    const { latitude: lat, longitude: lon } = pos.coords;
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code&timezone=auto`;
    const res  = await fetch(url);
    const json = await res.json();
    const temp = Math.round(json.current.temperature_2m as number);
    const code = json.current.weather_code as number;
    return { temp, ...weatherFromCode(code) };
  } catch { return null; }
}

// ─── Rewards types & config ───────────────────────────────────────────────────
const REWARDS_KEY = '@rewards_v1';
interface RewardsData {
  xp: number; focusSessions: number; completedTaskIds: string[];
  dailyLog: Record<string, number>; unlockedBadges: string[];
  lastPhraseTs: number; lastLevelShown: number;
}
const DEFAULT_REWARDS: RewardsData = {
  xp: 0, focusSessions: 0, completedTaskIds: [], dailyLog: {}, unlockedBadges: [], lastPhraseTs: 0, lastLevelShown: 1,
};
const XP_PER_TASK  = 20;
const XP_PER_FOCUS = 50;
const XP_PER_LEVEL = 200;
function calcLevel(xp: number)  { return Math.floor(xp / XP_PER_LEVEL) + 1; }
function xpInLevel(xp: number)  { return xp % XP_PER_LEVEL; }
function dayKey(d: Date = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function calcStreak(log: Record<string, number>): number {
  let streak = 0;
  const d = new Date();
  if (!log[dayKey(d)]) d.setDate(d.getDate() - 1);
  while (log[dayKey(d)] >= 1) { streak++; d.setDate(d.getDate() - 1); if (streak > 365) break; }
  return streak;
}
interface BadgeCfg { id: string; icon: keyof typeof Ionicons.glyphMap; color: string; name: string; desc: string; check: (r: RewardsData) => boolean; }
const BADGES: BadgeCfg[] = [
  { id:'primer-paso',     icon:'leaf',             color:'#43E97B', name:'Primer Paso',       desc:'Completa tu primer avance',          check: r => r.completedTaskIds.length >= 1  },
  { id:'en-camino',       icon:'flash',            color:'#FEE140', name:'En Camino',         desc:'Completa 5 avances',                 check: r => r.completedTaskIds.length >= 5  },
  { id:'enfocado',        icon:'aperture',         color:'#4FACFE', name:'Enfocado',          desc:'Completa 1 sesión de enfoque',       check: r => r.focusSessions >= 1            },
  { id:'maestro-enfoque', icon:'bulb',             color:'#FA709A', name:'Maestro del Foco',  desc:'5 sesiones de enfoque',              check: r => r.focusSessions >= 5            },
  { id:'coleccionista',   icon:'trophy',           color:'#F9CA24', name:'Coleccionista',     desc:'Completa 10 avances',                check: r => r.completedTaskIds.length >= 10 },
  { id:'dedicado',        icon:'ribbon',           color:'#9B59B6', name:'Dedicado',          desc:'Completa 25 avances',                check: r => r.completedTaskIds.length >= 25 },
  { id:'racha-3',         icon:'flame',            color:'#FF6B35', name:'3 Días Seguidos',   desc:'Activo 3 días consecutivos',         check: r => calcStreak(r.dailyLog) >= 3     },
  { id:'semana',          icon:'sunny',            color:'#FEE140', name:'Semana Perfecta',   desc:'Activo 7 días consecutivos',         check: r => calcStreak(r.dailyLog) >= 7     },
  { id:'constante',       icon:'diamond',          color:'#4FACFE', name:'Constante',         desc:'Activo 30 días consecutivos',        check: r => calcStreak(r.dailyLog) >= 30    },
];
function checkNewBadges(r: RewardsData): string[] {
  return BADGES.filter(b => !r.unlockedBadges.includes(b.id) && b.check(r)).map(b => b.id);
}
const OCD_PHRASES = [
  'No tienes que ser perfecto para avanzar. Solo dar un paso es suficiente.',
  'Tus pensamientos no te definen. Lo que haces con ellos sí.',
  'El orden que buscas está en ti, no solo en las cosas.',
  'Cada tarea completada es una victoria, sin importar su tamaño.',
  'Puedes sentir incertidumbre y aun así seguir adelante.',
  'No necesitas terminar todo hoy. Mañana también es tuyo.',
  'El progreso, no la perfección, es lo que importa.',
  'Descansar es parte del proceso, no una derrota.',
  'Un pensamiento repetitivo no es una orden. Puedes elegir.',
  'Eres más que tu lista de tareas.',
  'Hacer algo "suficientemente bien" es una habilidad poderosa.',
  'Tu cerebro trabaja mucho para protegerte. Dale amor, no solo exigencia.',
  'Hoy completaste algo. Eso ya es un logro real.',
  'La calma no es la ausencia de pensamientos; es saber que van a pasar.',
  'Paso a paso, día a día. Estás construyendo algo grande.',
];

// ─── Gradient card ────────────────────────────────────────────────────────────
function GradCard({ task, onToggle, onDelete, onEdit, onFocus }: {
  task: Task; onToggle: () => void; onDelete: () => void; onEdit: () => void; onFocus: () => void;
}) {
  const cat  = CATS[task.category];
  const done = task.completed;
  return (
    <View style={tc.wrap}>
      <LinearGradient colors={done ? ['#3A3A4A','#2A2A3A'] : cat.grad} start={{x:0,y:0}} end={{x:1,y:0}} style={tc.grad}>
        <View style={tc.inner}>
          <View style={tc.left}>
            <Text style={tc.catLabel}>{done ? 'Completada' : 'Por hacer'}</Text>
            <Text style={tc.taskText} numberOfLines={2}>{task.text}</Text>
            <View style={tc.meta}>
              <Ionicons name={cat.icon} size={11} color="rgba(255,255,255,0.7)" />
              <Text style={tc.metaTxt}>{cat.label}</Text>
              {task.dueDate && (
                <>
                  <Text style={tc.metaDot}>·</Text>
                  <Ionicons name="calendar-outline" size={11} color="rgba(255,255,255,0.7)" />
                  <Text style={tc.metaTxt}>{new Date(task.dueDate).toLocaleDateString('es-MX',{day:'numeric',month:'short'})}</Text>
                </>
              )}
              {(task.repeat || task.repeatGroupId) && (
                <>
                  <Text style={tc.metaDot}>·</Text>
                  <Ionicons name="repeat" size={11} color="rgba(255,255,255,0.7)" />
                </>
              )}
            </View>
          </View>
          <View style={tc.right}>
            <TouchableOpacity onPress={onToggle} style={[tc.circle, done && {backgroundColor:'rgba(255,255,255,0.3)'}]}>
              {done ? <Ionicons name="checkmark" size={18} color="#fff" /> : null}
            </TouchableOpacity>
            <View style={tc.actions}>
              {!done && (
                <TouchableOpacity onPress={onFocus} style={tc.actionBtn} hitSlop={{top:8,bottom:8,left:8,right:8}}>
                  <Ionicons name="play-circle" size={22} color="rgba(255,255,255,0.75)" />
                </TouchableOpacity>
              )}
              <TouchableOpacity onPress={onEdit} style={tc.actionBtn} hitSlop={{top:8,bottom:8,left:8,right:8}}>
                <Ionicons name="create-outline" size={20} color="rgba(255,255,255,0.65)" />
              </TouchableOpacity>
              <TouchableOpacity onPress={onDelete} style={tc.actionBtn} hitSlop={{top:8,bottom:8,left:8,right:8}}>
                <Ionicons name="close-circle" size={20} color="rgba(255,255,255,0.5)" />
              </TouchableOpacity>
            </View>
          </View>
        </View>
        {/* Decorative circles — non-interactive */}
        <View style={tc.decCircle} pointerEvents="none" />
        <View style={tc.decCircle2} pointerEvents="none" />
      </LinearGradient>
    </View>
  );
}
const tc = StyleSheet.create({
  wrap:      { marginBottom: 14, borderRadius: 20, overflow: 'hidden', shadowColor:'#000', shadowOffset:{width:0,height:4}, shadowOpacity:0.25, shadowRadius:12, elevation:6 },
  grad:      { minHeight: 100, justifyContent: 'center', position: 'relative', overflow: 'hidden' },
  inner:     { flexDirection:'row', alignItems:'center', padding:18, paddingRight:14 },
  left:      { flex:1, marginRight:10 },
  catLabel:  { fontSize:10, fontWeight:'700', color:'rgba(255,255,255,0.7)', textTransform:'uppercase', letterSpacing:1, marginBottom:4 },
  taskText:  { fontSize:17, fontWeight:'700', color:'#fff', marginBottom:6, lineHeight:22 },
  meta:      { flexDirection:'row', alignItems:'center', gap:5 },
  metaTxt:   { fontSize:11, color:'rgba(255,255,255,0.7)', fontWeight:'500' },
  metaDot:   { fontSize:11, color:'rgba(255,255,255,0.4)' },
  right:     { alignItems:'center', gap:8 },
  circle:    { width:36, height:36, borderRadius:18, borderWidth:2, borderColor:'rgba(255,255,255,0.6)', alignItems:'center', justifyContent:'center' },
  actions:   { flexDirection:'row', alignItems:'center', gap:6 },
  actionBtn: {},
  delBtn:    {},
  decCircle: { position:'absolute', width:120, height:120, borderRadius:60, backgroundColor:'rgba(255,255,255,0.06)', right:-20, top:-30 },
  decCircle2:{ position:'absolute', width:80, height:80, borderRadius:40, backgroundColor:'rgba(255,255,255,0.06)', right:40, bottom:-30 },
});

// ─── FadeIn wrapper ───────────────────────────────────────────────────────────
function FadeIn({ children, delay=0 }: { children: React.ReactNode; delay?: number }) {
  const op = useRef(new Animated.Value(0)).current;
  const ty = useRef(new Animated.Value(16)).current;
  useEffect(() => {
    Animated.parallel([
      Animated.timing(op, { toValue:1, duration:300, delay, useNativeDriver:true }),
      Animated.spring(ty, { toValue:0, delay, tension:100, friction:12, useNativeDriver:true }),
    ]).start();
  }, []);
  return <Animated.View style={{ opacity:op, transform:[{translateY:ty}] }}>{children}</Animated.View>;
}

// ─── Swipeable calendar row ─────────────────────────────────────────────────
function CalSwipeRow({ task, onFocus, onDelete }: { task: Task; onFocus: () => void; onDelete: () => void }) {
  const tx     = useRef(new Animated.Value(0)).current;
  const isOpen = useRef(false);
  const ACTION = 80;

  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderMove: (_, g) => {
      const base = isOpen.current ? -ACTION : 0;
      tx.setValue(Math.min(0, Math.max(base + g.dx, -ACTION)));
    },
    onPanResponderRelease: (_, g) => {
      const base = isOpen.current ? -ACTION : 0;
      const end  = base + g.dx;
      const open = end < -ACTION * 0.4;
      isOpen.current = open;
      Animated.spring(tx, { toValue: open ? -ACTION : 0, useNativeDriver: true }).start();
    },
  })).current;

  const close = () => { isOpen.current = false; Animated.spring(tx, { toValue: 0, useNativeDriver: true }).start(); };

  const confirmDelete = () => {
    close();
    onDelete();
  };

  const confirmStart = () => {
    if (task.completed) return;
    Alert.alert('Iniciar avance', `¿Deseas comenzar\n"${task.text}" ahora?`, [
      { text: 'Ahora no', style: 'cancel' },
      { text: '¡Comenzar!', onPress: onFocus },
    ]);
  };

  return (
    <View style={sw.outer}>
      <View style={sw.clip}>
        <View style={sw.deleteArea}>
          <TouchableOpacity style={sw.deleteBtn} onPress={confirmDelete} activeOpacity={0.8}>
            <Ionicons name="trash-outline" size={22} color="#fff" />
            <Text style={sw.deleteTxt}>Eliminar</Text>
          </TouchableOpacity>
        </View>
        <Animated.View style={[sw.row, { transform: [{ translateX: tx }] }]} {...pan.panHandlers}>
          <TouchableOpacity activeOpacity={task.completed ? 1 : 0.7} onPress={confirmStart}
            style={[sw.taskInner, { borderLeftColor: CATS[task.category].grad[0] }]}>
            <View style={[sw.dot, { backgroundColor: CATS[task.category].grad[0] }]} />
            <Text style={[sw.taskTxt, task.completed && { textDecorationLine: 'line-through', color: '#aaa' }]} numberOfLines={1}>
              {task.text}
            </Text>
            {(task.repeat || task.repeatGroupId) && <Ionicons name="repeat" size={13} color="#9B8FD8" />}
            {task.completed
              ? <Ionicons name="checkmark-circle" size={16} color="#22C55E" />
              : <Ionicons name="play-circle-outline" size={16} color="#6C63FF" />}
          </TouchableOpacity>
        </Animated.View>
      </View>
    </View>
  );
}
const sw = StyleSheet.create({
  outer:      { marginBottom: 8, borderRadius: 14, shadowColor: '#000', shadowOffset: {width:0,height:2}, shadowOpacity: 0.08, shadowRadius: 6, elevation: 2 },
  clip:       { overflow: 'hidden', borderRadius: 14, backgroundColor: '#EF4444' },
  deleteArea: { position: 'absolute', right: 0, top: 0, bottom: 0, width: 80, alignItems: 'center', justifyContent: 'center' },
  deleteBtn:  { alignItems: 'center', gap: 4 },
  deleteTxt:  { color: '#fff', fontSize: 11, fontWeight: '700' },
  row:        { backgroundColor: '#fff' },
  taskInner:  { flexDirection:'row', alignItems:'center', gap:10, padding:14, borderLeftWidth:4 },
  dot:        { width:8, height:8, borderRadius:4 },
  taskTxt:    { flex:1, fontSize:14, fontWeight:'600', color:'#333' },
});

// ─── Calendar Screen ──────────────────────────────────────────────────────────
// Cell width: accounts for header paddingHorizontal:16 on each side so 7 cells fit exactly
const CAL_CELL_W = Math.floor((W - 32) / 7);

function CalendarScreen({ tasks, onAddForDay, onFocus, onDelete }: {
  tasks: Task[]; onAddForDay: (ts: number) => void;
  onFocus: (t: Task) => void; onDelete: (t: Task) => void;
}) {
  const now      = new Date();
  const [year,  setYear]  = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth());
  const [sel,   setSel]   = useState<Date>(now);

  const total    = daysInMonth(year, month);
  const firstDay = firstDayOfMonth(year, month);  // 0=Sun … 6=Sat
  const cells    = Array.from({ length: firstDay + total }, (_, i) => i < firstDay ? null : i - firstDay + 1);

  const tasksForDay = (day: number) => {
    const d = new Date(year, month, day);
    return tasks.filter(t => isSameDay(taskDate(t), d));
  };

  const selTasks = tasks.filter(t => isSameDay(taskDate(t), sel));
  const prevMonth = () => { if (month === 0) { setMonth(11); setYear(y=>y-1); } else setMonth(m=>m-1); };
  const nextMonth = () => { if (month === 11) { setMonth(0); setYear(y=>y+1); } else setMonth(m=>m+1); };

  const selLabel = isSameDay(sel, now)
    ? 'Hoy'
    : sel.toLocaleDateString('es-MX',{weekday:'long',day:'numeric',month:'long'})
        .replace(/^(\w)/, c => c.toUpperCase());

  return (
    <ScrollView style={{flex:1, backgroundColor:'#F6F6FB'}} contentContainerStyle={{paddingBottom:32}} showsVerticalScrollIndicator={false}>

      {/* ── Header gradient ── */}
      <LinearGradient colors={['#6C63FF','#9B59B6']} style={cal.header}>

        {/* Month navigation */}
        <View style={cal.monthRow}>
          <TouchableOpacity style={cal.navBtn} onPress={prevMonth} hitSlop={{top:12,bottom:12,left:12,right:12}}>
            <Ionicons name="chevron-back" size={20} color="#fff" />
          </TouchableOpacity>
          <Text style={cal.monthTxt}>{MONTHS_ES[month]} {year}</Text>
          <TouchableOpacity style={cal.navBtn} onPress={nextMonth} hitSlop={{top:12,bottom:12,left:12,right:12}}>
            <Ionicons name="chevron-forward" size={20} color="#fff" />
          </TouchableOpacity>
        </View>

        {/* Day-of-week headers */}
        <View style={cal.weekRow}>
          {DAYS_ES.map(d => (
            <View key={d} style={cal.weekCell}>
              <Text style={cal.weekTxt}>{d}</Text>
            </View>
          ))}
        </View>

        {/* Day grid — CAL_CELL_W ensures exactly 7 per row */}
        <View style={cal.grid}>
          {cells.map((day, i) => {
            if (day === null) return <View key={`e${i}`} style={cal.cell} />;
            const d      = new Date(year, month, day);
            const isT    = isSameDay(d, now);
            const isSel  = isSameDay(d, sel);
            const hasDot = tasksForDay(day).length > 0;
            return (
              <TouchableOpacity key={`d${day}`} style={cal.cell}
                onPress={() => { Haptics.selectionAsync(); setSel(d); }}
                activeOpacity={0.7}>
                <View style={[
                  cal.dayCir,
                  isSel && cal.dayCirSel,
                  isT && !isSel && cal.dayCirToday,
                ]}>
                  <Text style={[
                    cal.dayNum,
                    isSel && {color:'#6C63FF', fontWeight:'800'},
                    isT && !isSel && {color:'#fff', fontWeight:'800'},
                  ]}>{day}</Text>
                </View>
                {hasDot && (
                  <View style={[cal.dot, {backgroundColor: isSel ? '#6C63FF' : 'rgba(255,255,255,0.85)'}]} />
                )}
              </TouchableOpacity>
            );
          })}
        </View>

      </LinearGradient>

      {/* ── Selected day panel ── */}
      <View style={cal.daySection}>
        <View style={cal.daySectionRow}>
          <View style={{flex:1}}>
            <Text style={cal.daySectionTitle}>{selLabel}</Text>
            {selTasks.length > 0 && (
              <Text style={cal.daySectionSub}>
                {selTasks.length} avance{selTasks.length === 1 ? '' : 's'}
              </Text>
            )}
          </View>
          <TouchableOpacity style={cal.addDayBtn} onPress={() => onAddForDay(sel.getTime())}>
            <Ionicons name="add" size={20} color="#6C63FF" />
          </TouchableOpacity>
        </View>

        {selTasks.length === 0
          ? <LinearGradient colors={['rgba(108,99,255,0.07)','rgba(155,89,182,0.05)']} style={cal.emptyCard}>
              <Ionicons name="calendar-outline" size={32} color="#C0BDD8" />
              <Text style={cal.emptyTxt}>Día tranquilo</Text>
              <Text style={cal.emptySub}>Toca + para agregar un avance</Text>
            </LinearGradient>
          : selTasks.map(t => (
              <CalSwipeRow key={t.id} task={t} onFocus={() => onFocus(t)} onDelete={() => onDelete(t)} />
            ))}
      </View>

    </ScrollView>
  );
}
const cal = StyleSheet.create({
  header:          { paddingTop: Platform.OS==='ios'?60:30, paddingBottom:20, paddingHorizontal:16 },
  monthRow:        { flexDirection:'row', alignItems:'center', justifyContent:'space-between', marginBottom:18 },
  navBtn:          { width:36, height:36, borderRadius:18, backgroundColor:'rgba(255,255,255,0.18)', alignItems:'center', justifyContent:'center' },
  monthTxt:        { fontSize:20, fontWeight:'800', color:'#fff' },
  weekRow:         { flexDirection:'row', marginBottom:6 },
  weekCell:        { width: CAL_CELL_W, alignItems:'center' },
  weekTxt:         { fontSize:12, fontWeight:'600', color:'rgba(255,255,255,0.6)' },
  grid:            { flexDirection:'row', flexWrap:'wrap' },
  cell:            { width: CAL_CELL_W, height:46, alignItems:'center', justifyContent:'center', marginBottom:2 },
  dayCir:          { width:36, height:36, borderRadius:18, alignItems:'center', justifyContent:'center' },
  dayCirSel:       { backgroundColor:'#fff' },
  dayCirToday:     { backgroundColor:'rgba(255,255,255,0.28)' },
  dayNum:          { fontSize:14, fontWeight:'600', color:'rgba(255,255,255,0.92)' },
  dot:             { width:4, height:4, borderRadius:2, marginTop:1 },
  daySection:      { padding:20, paddingTop:22 },
  daySectionRow:   { flexDirection:'row', alignItems:'center', marginBottom:16 },
  daySectionTitle: { fontSize:18, fontWeight:'800', color:'#222' },
  daySectionSub:   { fontSize:12, color:'#aaa', marginTop:2 },
  addDayBtn:       { width:38, height:38, borderRadius:19, backgroundColor:'rgba(108,99,255,0.1)', alignItems:'center', justifyContent:'center', borderWidth:1, borderColor:'rgba(108,99,255,0.2)' },
  emptyCard:       { borderRadius:20, padding:30, alignItems:'center', gap:8, marginTop:4 },
  emptyTxt:        { fontSize:15, fontWeight:'700', color:'#888' },
  emptySub:        { fontSize:12, color:'#bbb' },
  calTask:         { flexDirection:'row', alignItems:'center', gap:10, backgroundColor:'#fff', borderRadius:12, padding:14, marginBottom:8, borderLeftWidth:4 },
  calDot:          { width:8, height:8, borderRadius:4 },
  calTaskTxt:      { flex:1, fontSize:14, fontWeight:'600', color:'#333' },
});

// ─── Rewards Screen ───────────────────────────────────────────────────────────
function RewardsScreen({ rewards }: { rewards: RewardsData }) {
  const level  = calcLevel(rewards.xp);
  const xpNow  = xpInLevel(rewards.xp);
  const streak = calcStreak(rewards.dailyLog);
  const xpAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(xpAnim, { toValue: xpNow / XP_PER_LEVEL, duration: 900, useNativeDriver: false }).start();
  }, [xpNow]);

  return (
    <ScrollView style={{ flex:1, backgroundColor:'#F6F6FB' }} contentContainerStyle={{ paddingBottom:40 }} showsVerticalScrollIndicator={false}>
      <LinearGradient colors={['#6C63FF','#9B59B6']} style={rw.hero}>
        <Text style={rw.levelLabel}>NIVEL</Text>
        <Text style={rw.levelNum}>{level}</Text>
        <Text style={rw.xpTxt}>{rewards.xp} XP totales</Text>
        <View style={rw.barWrap}>
          <Animated.View style={[rw.bar, { width: xpAnim.interpolate({ inputRange:[0,1], outputRange:['0%','100%'] }) }]} />
        </View>
        <Text style={rw.barSub}>{xpNow} / {XP_PER_LEVEL} XP para nivel {level + 1}</Text>
        <View style={rw.streakRow}>
          <Ionicons name={streak >= 3 ? 'flame' : 'flame-outline'} size={20} color={streak >= 3 ? '#FEE140' : 'rgba(255,255,255,0.6)'} />
          <Text style={rw.streakTxt}>
            {streak > 0 ? `${streak} día${streak === 1 ? '' : 's'} consecutivo${streak === 1 ? '' : 's'}` : 'Retoma tu camino hoy ✨'}
          </Text>
        </View>
      </LinearGradient>

      {/* Mis insignias — earned badges */}
      <View style={rw.section}>
        <View style={rw.sectionHeader}>
          <Text style={rw.sectionTitle}>Mis insignias</Text>
          {rewards.unlockedBadges.length > 0 && (
            <View style={rw.badgeCount}>
              <Text style={rw.badgeCountTxt}>{rewards.unlockedBadges.length}/{BADGES.length}</Text>
            </View>
          )}
        </View>
        {rewards.unlockedBadges.length === 0 ? (
          <View style={rw.emptyBadges}>
            <View style={rw.emptyBadgeIcon}>
              <Ionicons name="leaf-outline" size={32} color="#B3A9FF" />
            </View>
            <Text style={rw.emptyBadgeTxt}>¡Completa avances para desbloquear tus primeras insignias!</Text>
          </View>
        ) : (
          <View style={rw.badgeGrid}>
            {BADGES.filter(b => rewards.unlockedBadges.includes(b.id)).map(b => (
              <View key={b.id} style={rw.badgeCard}>
                <LinearGradient colors={[b.color, b.color + 'BB']} style={rw.badgeIconWrap}>
                  <Ionicons name={b.icon} size={26} color="#fff" />
                </LinearGradient>
                <View style={rw.badgeCheck}>
                  <Ionicons name="checkmark-circle" size={16} color={b.color} />
                </View>
                <Text style={rw.badgeName}>{b.name}</Text>
                <Text style={rw.badgeDesc} numberOfLines={2}>{b.desc}</Text>
              </View>
            ))}
          </View>
        )}
      </View>

      {/* Por desbloquear — locked badges (compact) */}
      {BADGES.some(b => !rewards.unlockedBadges.includes(b.id)) && (
        <View style={rw.section}>
          <Text style={rw.sectionTitleSub}>Por desbloquear</Text>
          <View style={rw.badgeGrid}>
            {BADGES.filter(b => !rewards.unlockedBadges.includes(b.id)).map(b => (
              <View key={b.id} style={[rw.badgeCard, rw.badgeLocked]}>
                <View style={rw.badgeIconWrapLocked}>
                  <Ionicons name={b.icon} size={22} color="#C0BBFF" />
                </View>
                <View style={rw.lock}><Ionicons name="lock-closed" size={11} color="#C0BBFF" /></View>
                <Text style={rw.badgeNameLocked}>{b.name}</Text>
                <Text style={rw.badgeDescLocked} numberOfLines={2}>{b.desc}</Text>
              </View>
            ))}
          </View>
        </View>
      )}
    </ScrollView>
  );
}
const rw = StyleSheet.create({
  hero:              { paddingTop: Platform.OS==='ios'?60:30, paddingBottom:28, paddingHorizontal:24, alignItems:'center' },
  levelLabel:        { fontSize:11, fontWeight:'700', color:'rgba(255,255,255,0.6)', letterSpacing:2, marginBottom:4 },
  levelNum:          { fontSize:72, fontWeight:'900', color:'#fff', lineHeight:78 },
  xpTxt:             { fontSize:13, color:'rgba(255,255,255,0.7)', marginBottom:12 },
  barWrap:           { width:'100%', height:8, backgroundColor:'rgba(255,255,255,0.2)', borderRadius:4, overflow:'hidden', marginBottom:6 },
  bar:               { height:8, backgroundColor:'#FEE140', borderRadius:4 },
  barSub:            { fontSize:11, color:'rgba(255,255,255,0.65)', marginBottom:16 },
  streakRow:         { flexDirection:'row', alignItems:'center', gap:8, backgroundColor:'rgba(255,255,255,0.15)', paddingHorizontal:16, paddingVertical:8, borderRadius:20 },
  streakTxt:         { fontSize:13, color:'#fff', fontWeight:'700' },
  section:           { margin:20, marginBottom:0 },
  sectionHeader:     { flexDirection:'row', alignItems:'center', justifyContent:'space-between', marginBottom:14 },
  sectionTitle:      { fontSize:18, fontWeight:'800', color:'#222' },
  sectionTitleSub:   { fontSize:15, fontWeight:'700', color:'#999', marginBottom:14 },
  badgeCount:        { backgroundColor:'rgba(108,99,255,0.12)', paddingHorizontal:10, paddingVertical:3, borderRadius:12 },
  badgeCountTxt:     { fontSize:12, fontWeight:'800', color:'#6C63FF' },
  badgeGrid:         { flexDirection:'row', flexWrap:'wrap', gap:10 },
  badgeCard:         { width:(W-60)/3, backgroundColor:'#fff', borderRadius:18, padding:12, alignItems:'center', gap:4, shadowColor:'#6C63FF', shadowOffset:{width:0,height:3}, shadowOpacity:0.12, shadowRadius:8, elevation:3 },
  badgeLocked:       { backgroundColor:'#F4F3FF', shadowColor:'#000', shadowOpacity:0.04, elevation:1 },
  badgeIconWrap:     { width:56, height:56, borderRadius:16, alignItems:'center', justifyContent:'center', marginBottom:4 },
  badgeIconWrapLocked:{ width:52, height:52, borderRadius:14, alignItems:'center', justifyContent:'center', marginBottom:4, backgroundColor:'rgba(195,191,255,0.18)', borderWidth:1.5, borderColor:'rgba(195,191,255,0.4)', borderStyle:'dashed' },
  badgeCheck:        { position:'absolute', top:8, right:8 },
  badgeName:         { fontSize:11, fontWeight:'800', color:'#333', textAlign:'center' },
  badgeNameLocked:   { fontSize:11, fontWeight:'700', color:'#C0BBFF', textAlign:'center' },
  badgeDesc:         { fontSize:9, color:'#888', textAlign:'center', lineHeight:13 },
  badgeDescLocked:   { fontSize:9, color:'#C8C4F8', textAlign:'center', lineHeight:13 },
  lock:              { position:'absolute', top:8, right:8 },
  emptyBadges:       { alignItems:'center', paddingVertical:32, paddingHorizontal:20, backgroundColor:'rgba(108,99,255,0.05)', borderRadius:20, borderWidth:1.5, borderColor:'rgba(108,99,255,0.1)', borderStyle:'dashed' },
  emptyBadgeIcon:    { width:64, height:64, borderRadius:32, backgroundColor:'rgba(108,99,255,0.08)', alignItems:'center', justifyContent:'center', marginBottom:12 },
  emptyBadgeTxt:     { fontSize:14, color:'#9B8FD8', textAlign:'center', lineHeight:20, fontWeight:'500' },
});

// ─── Notifs Screen ────────────────────────────────────────────────────────────
const MINDFUL_NOTIF_PHRASES = [
  'Cada recordatorio es un abrazo de tu yo del futuro.',
  'No hay urgencia. Hay presencia.',
  'Un avance a la vez. Eso es suficiente.',
  'Tu ritmo es válido. No hay carreras aquí.',
  'Recuerda: pedir ayuda también es avanzar.',
  'No tienes que estar al 100% para empezar.',
  'Cada pequeño paso cuenta más de lo que crees.',
  'Hoy es suficiente hacer una sola cosa bien.',
  'Tu esfuerzo de hoy es la semilla de mañana.',
  'Respira. Ya estás haciendo lo mejor que puedes.',
  'El progreso no siempre se ve, pero siempre está ahí.',
  'No compitas con nadie. Sigue tu propio ritmo.',
  'Está bien descansar. El descanso también es avanzar.',
  'No necesitas la perfección. Solo necesitas empezar.',
  'Cada avance, por pequeño que sea, merece celebrarse.',
  'Tu bienestar siempre va primero. Las tareas esperan.',
  'Un momento de calma puede cambiar el resto del día.',
  'Hacer lo suficiente es suficiente.',
  'Lo que hoy parece difícil, mañana será una historia de fuerza.',
  'No tienes que tenerlo todo claro para dar el siguiente paso.',
  'Confía en el proceso, aunque no veas el camino completo.',
  'Ser amable contigo mismo es la tarea más importante.',
  'El mejor momento para empezar es el que tienes ahora.',
  'No te juzgues por lo que no hiciste; celebra lo que sí hiciste.',
  'Cada momento de atención plena es un regalo que te das.',
  'Tu mente merece pausas tanto como tu cuerpo.',
  'Hoy elegiste estar presente. Eso ya es mucho.',
  'No todas las batallas merecen toda tu energía.',
  'Soltar también es una forma de avanzar.',
  'El caos de hoy puede ser la claridad de mañana.',
  'Eres más capaz de lo que tu mente ansiosa te dice.',
  'No tienes que resolver todo hoy.',
  'Cada lista completada es un mapa de tu fortaleza.',
  'Tus pensamientos son nubes; tú eres el cielo.',
  'Incluso en los días difíciles, sigues avanzando.',
  'Un recordatorio no es una crítica; es un compañero fiel.',
  'El orden interior comienza con un respiro profundo.',
  'Eres exactamente donde necesitas estar ahora mismo.',
  'La gentileza contigo mismo es el mejor punto de partida.',
  'No hay una manera incorrecta de cuidarte.',
  'Cada tarea que pospones también te merece comprensión.',
  'Hoy, solo un paso. Eso es todo lo que se necesita.',
  'Confía en que ya sabes más de lo que crees.',
  'Tu lista de pendientes no define tu valor.',
  'Cuando todo parece urgente, nada lo es realmente.',
  'El equilibrio no es perfección; es ajuste constante.',
  'Haz lo que puedas con lo que tienes donde estás.',
  'La autocompasión es la base de toda productividad real.',
  'Cada "no puedo ahora" es también un "sí a lo que importa".',
  'Celebrar el intento es tan válido como celebrar el resultado.',
  'Tu historia no termina en este momento difícil.',
  'Las pausas son parte del ritmo, no interrupciones.',
  'Nada está tan urgente como tu paz mental.',
  'Recuerda: mañana empieza desde la amabilidad de hoy.',
  'No necesitas motivación perfecta para dar un paso imperfecto.',
  'Tus recordatorios están aquí para apoyarte, no para presionarte.',
  'Lo que sientes ahora es temporal. Tu capacidad es permanente.',
  'Cada tarea completada es una promesa cumplida a ti mismo.',
  'No hay versión de ti que necesite ser más perfecta.',
  'El desorden de hoy no define el orden de mañana.',
  'Tu atención es valiosa. Cuídala como un recurso precioso.',
  'Hacer preguntas también es avanzar.',
  'Reconocer lo que necesitas es un acto de valentía.',
  'Está bien no saber por dónde empezar. El inicio siempre aparece.',
  'Cada momento de enfoque es una inversión en tu bienestar.',
  'No te restes mérito por lo que parece "poco".',
  'La paciencia contigo mismo es la herramienta más poderosa.',
  'Un pequeño orden en tu lista puede traer calma a tu mente.',
  'No hay prisa. El tiempo que tomas es tiempo bien usado.',
  'Fluye con lo que puedes hacer hoy.',
  'Cada avance imperfecto supera a la perfección que no llegó.',
  'Hoy eliges cómo responder. Eso es libertad.',
  'Tu mente necesita espacio, no solo eficiencia.',
  'Está bien que algunas cosas queden para mañana.',
  'Reconocer tus límites es inteligencia emocional, no derrota.',
  'Cada pequeña victoria merece un momento de reconocimiento.',
  'Tu esfuerzo no siempre se ve, pero siempre tiene valor.',
  'El mejor plan es el que realmente puedes seguir.',
  'Tomar un descanso no te resta puntos; te recarga.',
  'Haz la próxima cosa correcta. Solo la próxima.',
  'No te compares con quien eras ayer en tu peor día.',
  'Incluso las raíces necesitan oscuridad para crecer.',
  'La lista puede esperar. Tu calma, no.',
  'Cada "lo intenté" importa tanto como cada "lo logré".',
  'No necesitas permiso para tomarte un momento.',
  'Tu ritmo es tuyo. Defiéndelo con amabilidad.',
  'Avanzar despacio sigue siendo avanzar.',
  'Hoy te elegiste a ti. Eso siempre es lo correcto.',
  'El agobio es una señal, no un destino.',
  'Tus logros de hoy ya son parte de quién serás mañana.',
  'Cuando no sabes qué hacer, empezar por lo pequeño siempre funciona.',
  'El cuidado propio no es egoísmo; es necesidad.',
  'Tu presencia aquí, ahora, ya es suficiente.',
  'Una tarea a la vez es una vida a la vez.',
  'No tienes que ganarte el descanso. Ya lo mereces.',
  'La brújula interna siempre apunta hacia lo que importa.',
  'Cada lista que abres es una oportunidad de honrar tu tiempo.',
  'La constancia gentil siempre supera la intensidad agotadora.',
  'Hoy no tienes que ser extraordinario. Solo presente.',
  'Cada recordatorio que respondes es una conversación contigo mismo.',
  'No hay orden equivocado si el proceso te cuida.',
];

function NotifsScreen({ tasks, onFocus, onDelete }: { tasks: Task[]; onFocus: (t: Task) => void; onDelete: (t: Task) => void }) {
  const [scheduled, setScheduled] = useState<Notifications.NotificationRequest[]>([]);
  const [quoteIdx]  = useState(() => Math.floor(Math.random() * MINDFUL_NOTIF_PHRASES.length));
  useEffect(() => {
    Notifications.getAllScheduledNotificationsAsync().then(setScheduled);
  }, []);

  const overdue  = tasks.filter(t => !t.completed && t.dueDate && t.dueDate < Date.now());
  const dueSoon  = tasks.filter(t => !t.completed && t.dueDate && t.dueDate > Date.now() && t.dueDate - Date.now() < 7*86400000);
  const allGood  = overdue.length === 0 && dueSoon.length === 0;

  const confirmFocus = (t: Task) => Alert.alert(
    'Comenzar con calma',
    `¿Listo para dedicarle un momento a\n"${t.text}"?`,
    [{ text: 'Ahora no', style: 'cancel' }, { text: '¡Vamos!', onPress: () => onFocus(t) }]
  );
  const confirmDelete = (t: Task) => Alert.alert(
    'Soltar este avance',
    `¿Deseas eliminar "${t.text}"?\nNo pasa nada, puedes volver a agregarlo cuando quieras.`,
    [{ text: 'Cancelar', style: 'cancel' }, { text: 'Eliminar', style: 'destructive', onPress: () => onDelete(t) }]
  );

  return (
    <ScrollView style={{flex:1,backgroundColor:'#F6F6FB'}} contentContainerStyle={{paddingBottom:40}} showsVerticalScrollIndicator={false}>

      {/* ── Hero mindful ── */}
      <LinearGradient colors={['#6C63FF','#9B59B6']} style={nf.hero}>
        <View style={nf.heroTop}>
          <LinearGradient colors={['rgba(255,255,255,0.25)','rgba(255,255,255,0.12)']} style={nf.heroIconBox}>
            <Ionicons name="heart" size={26} color="#fff" />
          </LinearGradient>
          <View style={{flex:1}}>
            <Text style={nf.heroTitle}>Tu espacio</Text>
            <Text style={nf.heroSub}>Aquí sin juicios, solo apoyo</Text>
          </View>
        </View>
        {/* Mindful daily quote */}
        <View style={nf.quoteBox}>
          <Ionicons name="leaf-outline" size={14} color="rgba(255,255,255,0.7)" style={{marginTop:2}} />
          <Text style={nf.quoteTxt}>{MINDFUL_NOTIF_PHRASES[quoteIdx]}</Text>
        </View>
        {/* Stats pill row */}
        <View style={nf.statsRow}>
          <View style={nf.statBlock}>
            <Text style={nf.statNum}>{overdue.length}</Text>
            <Text style={nf.statLbl}>Pendientes</Text>
          </View>
          <View style={nf.statSep} />
          <View style={nf.statBlock}>
            <Text style={nf.statNum}>{dueSoon.length}</Text>
            <Text style={nf.statLbl}>Esta semana</Text>
          </View>
          <View style={nf.statSep} />
          <View style={nf.statBlock}>
            <Text style={nf.statNum}>{scheduled.length}</Text>
            <Text style={nf.statLbl}>Recordatorios</Text>
          </View>
        </View>
        <View style={nf.wave1} /><View style={nf.wave2} />
      </LinearGradient>

      {/* ── Overdue → warm amber, not scary red ── */}
      {overdue.length > 0 && (
        <View style={nf.section}>
          <View style={nf.secHeader}>
            <LinearGradient colors={['#F59E0B','#FBBF24']} style={nf.secIconWrap}>
              <Ionicons name="hourglass-outline" size={14} color="#fff" />
            </LinearGradient>
            <View style={{flex:1}}>
              <Text style={nf.secTitle}>Esperando tu atención</Text>
              <Text style={nf.secDesc}>Sin prisa — cada uno a su tiempo</Text>
            </View>
            <View style={[nf.pill,{backgroundColor:'#FEF3C7'}]}>
              <Text style={[nf.pillTxt,{color:'#D97706'}]}>{overdue.length}</Text>
            </View>
          </View>
          {overdue.map(t => (
            <View key={t.id} style={nf.card}>
              <View style={[nf.cardStripe,{backgroundColor:'#F59E0B'}]} />
              <LinearGradient colors={['#FEF3C7','#FDE68A']} style={nf.cardBadge}>
                <Ionicons name={CATS[t.category].icon} size={16} color="#D97706" />
              </LinearGradient>
              <View style={{flex:1}}>
                <Text style={nf.cardTxt}>{t.text}</Text>
                <View style={nf.cardMeta}>
                  <Ionicons name="calendar-outline" size={11} color="#bbb" />
                  <Text style={nf.cardSub}>
                    {new Date(t.dueDate!).toLocaleDateString('es-MX',{weekday:'short',day:'numeric',month:'short'})}
                  </Text>
                  <View style={[nf.catChip,{backgroundColor: CATS[t.category].grad[0]+'22'}]}>
                    <Text style={[nf.catChipTxt,{color:CATS[t.category].grad[0]}]}>{CATS[t.category].label}</Text>
                  </View>
                </View>
              </View>
              <View style={nf.cardActions}>
                <TouchableOpacity style={nf.cardBtn} onPress={() => confirmFocus(t)}>
                  <Ionicons name="play-circle" size={30} color="#6C63FF" />
                </TouchableOpacity>
                <TouchableOpacity style={nf.cardBtn} onPress={() => confirmDelete(t)}>
                  <Ionicons name="trash-outline" size={22} color="#F59E0B" />
                </TouchableOpacity>
              </View>
            </View>
          ))}
        </View>
      )}

      {/* ── Due soon ── */}
      {dueSoon.length > 0 && (
        <View style={nf.section}>
          <View style={nf.secHeader}>
            <LinearGradient colors={['#6C63FF','#9B59B6']} style={nf.secIconWrap}>
              <Ionicons name="time-outline" size={14} color="#fff" />
            </LinearGradient>
            <View style={{flex:1}}>
              <Text style={nf.secTitle}>Próximamente</Text>
              <Text style={nf.secDesc}>Lo tienes — esta semana puedes lograrlo</Text>
            </View>
            <View style={[nf.pill,{backgroundColor:'rgba(108,99,255,0.10)'}]}>
              <Text style={[nf.pillTxt,{color:'#6C63FF'}]}>{dueSoon.length}</Text>
            </View>
          </View>
          {dueSoon.map(t => (
            <View key={t.id} style={nf.card}>
              <View style={[nf.cardStripe,{backgroundColor:CATS[t.category].grad[0]}]} />
              <LinearGradient colors={CATS[t.category].grad} style={nf.cardBadge}>
                <Ionicons name={CATS[t.category].icon} size={16} color="#fff" />
              </LinearGradient>
              <View style={{flex:1}}>
                <Text style={nf.cardTxt}>{t.text}</Text>
                <View style={nf.cardMeta}>
                  <Ionicons name="time-outline" size={11} color="#bbb" />
                  <Text style={nf.cardSub}>
                    {new Date(t.dueDate!).toLocaleDateString('es-MX',{weekday:'short',day:'numeric',month:'short'})}
                  </Text>
                  <View style={[nf.catChip,{backgroundColor:CATS[t.category].grad[0]+'22'}]}>
                    <Text style={[nf.catChipTxt,{color:CATS[t.category].grad[0]}]}>{CATS[t.category].label}</Text>
                  </View>
                </View>
              </View>
              <View style={nf.cardActions}>
                <TouchableOpacity style={nf.cardBtn} onPress={() => confirmFocus(t)}>
                  <Ionicons name="play-circle" size={30} color="#6C63FF" />
                </TouchableOpacity>
                <TouchableOpacity style={nf.cardBtn} onPress={() => confirmDelete(t)}>
                  <Ionicons name="trash-outline" size={22} color="#C0BDD8" />
                </TouchableOpacity>
              </View>
            </View>
          ))}
        </View>
      )}

      {/* ── Scheduled reminders ── */}
      {scheduled.length > 0 && (
        <View style={nf.section}>
          <View style={nf.secHeader}>
            <LinearGradient colors={['#43E97B','#38F9D7']} style={nf.secIconWrap}>
              <Ionicons name="alarm-outline" size={14} color="#fff" />
            </LinearGradient>
            <View style={{flex:1}}>
              <Text style={nf.secTitle}>Recordatorios activos</Text>
              <Text style={nf.secDesc}>Están ahí cuando los necesitas</Text>
            </View>
            <View style={[nf.pill,{backgroundColor:'rgba(67,233,123,0.12)'}]}>
              <Text style={[nf.pillTxt,{color:'#22C55E'}]}>{scheduled.length}</Text>
            </View>
          </View>
          {scheduled.map(n => (
            <View key={n.identifier} style={[nf.card,{alignItems:'flex-start'}]}>
              <View style={[nf.cardStripe,{backgroundColor:'#43E97B'}]} />
              <LinearGradient colors={['#43E97B','#38F9D7']} style={nf.cardBadge}>
                <Ionicons name="alarm" size={16} color="#fff" />
              </LinearGradient>
              <Text style={[nf.cardTxt,{flex:1}]} numberOfLines={2}>{String(n.content.body ?? n.content.title)}</Text>
            </View>
          ))}
        </View>
      )}

      {/* ── All good ── */}
      {allGood && (
        <View style={nf.emptyWrap}>
          <LinearGradient colors={['rgba(108,99,255,0.09)','rgba(155,89,182,0.05)']} style={nf.emptyCard}>
            <LinearGradient colors={['#6C63FF','#9B59B6']} style={nf.emptyIconBox}>
              <Ionicons name="sparkles" size={28} color="#fff" />
            </LinearGradient>
            <Text style={nf.emptyTitle}>¡Estás en calma!</Text>
            <Text style={nf.emptySub}>No hay nada pendiente ahora mismo.{'\n'}Disfruta este momento de tranquilidad.</Text>
            <View style={nf.emptyQuoteBox}>
              <Ionicons name="leaf-outline" size={13} color="#9B59B6" />
              <Text style={nf.emptyQuoteTxt}>{MINDFUL_NOTIF_PHRASES[quoteIdx]}</Text>
            </View>
          </LinearGradient>
        </View>
      )}
    </ScrollView>
  );
}
const nf = StyleSheet.create({
  hero:         { paddingTop: Platform.OS==='ios'?60:36, paddingBottom:28, paddingHorizontal:20, overflow:'hidden', position:'relative' },
  heroTop:      { flexDirection:'row', alignItems:'center', gap:14, marginBottom:14 },
  heroIconBox:  { width:52, height:52, borderRadius:16, alignItems:'center', justifyContent:'center' },
  heroTitle:    { fontSize:22, fontWeight:'900', color:'#fff' },
  heroSub:      { fontSize:12, color:'rgba(255,255,255,0.7)', fontWeight:'500', marginTop:2 },
  quoteBox:     { flexDirection:'row', alignItems:'flex-start', gap:8, backgroundColor:'rgba(255,255,255,0.12)', borderRadius:14, padding:12, marginBottom:14 },
  quoteTxt:     { flex:1, fontSize:12, color:'rgba(255,255,255,0.85)', fontStyle:'italic', lineHeight:18 },
  statsRow:     { flexDirection:'row', backgroundColor:'rgba(255,255,255,0.15)', borderRadius:18, paddingHorizontal:20, paddingVertical:14, zIndex:2 },
  statBlock:    { flex:1, alignItems:'center', gap:2 },
  statNum:      { fontSize:22, fontWeight:'900', color:'#fff' },
  statLbl:      { fontSize:10, color:'rgba(255,255,255,0.75)', fontWeight:'600', textAlign:'center' },
  statSep:      { width:1, backgroundColor:'rgba(255,255,255,0.25)', marginHorizontal:4 },
  wave1:        { position:'absolute', width:160, height:160, borderRadius:80,  backgroundColor:'rgba(255,255,255,0.07)', right:-20, top:-40 },
  wave2:        { position:'absolute', width:100, height:100, borderRadius:50,  backgroundColor:'rgba(255,255,255,0.05)', right:60, top:10 },
  section:      { marginHorizontal:16, marginTop:20 },
  secHeader:    { flexDirection:'row', alignItems:'center', gap:10, marginBottom:12 },
  secIconWrap:  { width:32, height:32, borderRadius:10, alignItems:'center', justifyContent:'center' },
  secTitle:     { fontSize:15, fontWeight:'800', color:'#222' },
  secDesc:      { fontSize:11, color:'#aaa', fontWeight:'500' },
  pill:         { paddingHorizontal:10, paddingVertical:3, borderRadius:12 },
  pillTxt:      { fontSize:12, fontWeight:'800' },
  card:         { flexDirection:'row', alignItems:'center', gap:12, backgroundColor:'#fff', borderRadius:16, padding:14, marginBottom:10, shadowColor:'#000', shadowOffset:{width:0,height:2}, shadowOpacity:0.06, shadowRadius:8, elevation:3, overflow:'hidden' },
  cardStripe:   { position:'absolute', left:0, top:0, bottom:0, width:4 },
  cardBadge:    { width:38, height:38, borderRadius:12, alignItems:'center', justifyContent:'center' },
  cardTxt:      { fontSize:14, fontWeight:'700', color:'#222' },
  cardMeta:     { flexDirection:'row', alignItems:'center', gap:6, marginTop:4, flexWrap:'wrap' },
  cardSub:      { fontSize:11, color:'#aaa', fontWeight:'500' },
  catChip:      { paddingHorizontal:8, paddingVertical:2, borderRadius:8 },
  catChipTxt:   { fontSize:10, fontWeight:'700' },
  cardActions:  { flexDirection:'row', alignItems:'center', gap:2 },
  cardBtn:      { padding:3 },
  emptyWrap:    { margin:20, paddingTop:8 },
  emptyCard:    { borderRadius:24, padding:32, alignItems:'center', gap:12 },
  emptyIconBox: { width:64, height:64, borderRadius:20, alignItems:'center', justifyContent:'center', marginBottom:4 },
  emptyTitle:   { fontSize:20, fontWeight:'900', color:'#6C63FF' },
  emptySub:     { fontSize:13, color:'#888', textAlign:'center', lineHeight:20 },
  emptyQuoteBox:{ flexDirection:'row', alignItems:'flex-start', gap:6, backgroundColor:'rgba(108,99,255,0.07)', borderRadius:12, padding:10, marginTop:4 },
  emptyQuoteTxt:{ flex:1, fontSize:12, color:'#9B59B6', fontStyle:'italic', lineHeight:17 },
});


// ─── Add Task Modal ───────────────────────────────────────────────────────────
function AddModal({ visible, onClose, onAdd, prefillDate, editTask }: {
  visible: boolean; onClose: ()=>void;
  onAdd: (t:Omit<Task,'id'|'createdAt'|'completed'>)=>void;
  prefillDate?: number; editTask?: Task;
}) {
  const isEdit = !!editTask;
  const [text,          setText]          = useState('');
  const [cat,           setCat]           = useState<CatKey>('personal');
  const [reminderAt,    setReminderAt]    = useState<Date | null>(null);
  const [showDatePkr,   setShowDatePkr]   = useState(false);
  const [showTimePkr,   setShowTimePkr]   = useState(false);
  const [repeatOn,      setRepeatOn]      = useState(false);
  const [repeatDays,    setRepeatDays]    = useState<number[]>([]);
  const [repeatEndDate, setRepeatEndDate] = useState<Date | null>(null);
  const [showRepeatEnd, setShowRepeatEnd] = useState(false);

  // Prefill when editing
  useEffect(() => {
    if (editTask && visible) {
      setText(editTask.text);
      setCat(editTask.category);
      setReminderAt(editTask.dueDate ? new Date(editTask.dueDate) : null);
      setShowDatePkr(false);
      setShowTimePkr(!!editTask.dueDate);
      setRepeatOn(!!editTask.repeat);
      setRepeatDays(editTask.repeat?.days ?? []);
      setRepeatEndDate(editTask.repeat?.endDate ? new Date(editTask.repeat.endDate) : null);
      setShowRepeatEnd(!!editTask.repeat?.endDate);
    }
  }, [editTask?.id, visible]);

  useEffect(() => {
    if (prefillDate && !editTask) {
      const d = new Date(prefillDate);
      d.setHours(9, 0, 0, 0);
      setReminderAt(d);
      setShowTimePkr(true);
      setShowDatePkr(false);
    }
  }, [prefillDate]);

  const clearReminder = () => {
    setReminderAt(null); setShowDatePkr(false); setShowTimePkr(false);
  };

  const quickSet = (offsetDays: number) => {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    d.setHours(9, 0, 0, 0);
    setReminderAt(d);
    setShowDatePkr(false);
    setShowTimePkr(true);
    Haptics.selectionAsync();
  };

  const onDateChange = (_: DateTimePickerEvent, sel?: Date) => {
    if (Platform.OS === 'android') setShowDatePkr(false);
    if (!sel) return;
    const d = new Date(sel);
    const prev = reminderAt ?? new Date();
    d.setHours(prev.getHours(), prev.getMinutes(), 0, 0);
    setReminderAt(d);
    if (Platform.OS === 'android') setShowTimePkr(true);
  };

  const onTimeChange = (_: DateTimePickerEvent, sel?: Date) => {
    if (Platform.OS === 'android') setShowTimePkr(false);
    if (!sel || !reminderAt) return;
    const d = new Date(reminderAt);
    d.setHours(sel.getHours(), sel.getMinutes(), 0, 0);
    setReminderAt(d);
  };

  const submit = () => {
    if (!text.trim()) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const repeatData: TaskRepeat | undefined = (repeatOn && repeatDays.length > 0)
      ? { days: repeatDays, endDate: repeatEndDate?.getTime() }
      : undefined;
    onAdd({ text: text.trim(), category: cat, dueDate: reminderAt?.getTime(), repeat: repeatData });
    if (!isEdit) { setText(''); setCat('personal'); setRepeatOn(false); setRepeatDays([]); setRepeatEndDate(null); setShowRepeatEnd(false); }
    setReminderAt(null); setShowDatePkr(false); setShowTimePkr(false);
    onClose();
  };

  const formatReminder = (d: Date) => {
    const today    = new Date();
    const tomorrow = new Date(); tomorrow.setDate(today.getDate() + 1);
    const dateStr  = isSameDay(d, today)    ? 'Hoy'
                   : isSameDay(d, tomorrow) ? 'Mañana'
                   : d.toLocaleDateString('es-ES', { weekday:'short', day:'numeric', month:'short' });
    const timeStr  = d.toLocaleTimeString('es-ES', { hour:'2-digit', minute:'2-digit', hour12:false });
    return `${dateStr} · ${timeStr}`;
  };

  const QUICK: [string, number, keyof typeof Ionicons.glyphMap][] = [
    ['Hoy',    0, 'sunny-outline'],
    ['Mañana', 1, 'moon-outline'],
  ];

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <KeyboardAvoidingView style={{flex:1, backgroundColor:'#F6F6FB'}} behavior={Platform.OS==='ios'?'padding':'height'}>

        {/* ── Gradient header with input ── */}
        <LinearGradient colors={isEdit ? ['#43E97B','#38F9D7'] : CATS[cat].grad} style={md.header}>
          {/* Top bar */}
          <View style={md.topBar}>
            <TouchableOpacity onPress={onClose} style={md.cancelBtn} hitSlop={{top:12,bottom:12,left:12,right:12}}>
              <Ionicons name="chevron-down" size={22} color="rgba(255,255,255,0.85)" />
              <Text style={md.cancelTxt}>Cancelar</Text>
            </TouchableOpacity>
            <View style={md.headerCenterIcon}>
              <Ionicons name={isEdit ? 'create-outline' : CATS[cat].icon} size={22} color="rgba(255,255,255,0.9)" />
            </View>
            <View style={{width:80}} />
          </View>

          <Text style={md.headerTitle}>{isEdit ? 'Editar avance' : '¿Qué quieres lograr?'}</Text>

          {/* Floating input card */}
          <View style={md.inputCard}>
            <TextInput
              style={md.input}
              placeholder="Describe tu avance…"
              placeholderTextColor="rgba(108,99,255,0.35)"
              value={text}
              onChangeText={setText}
              multiline
              autoFocus
            />
          </View>
        </LinearGradient>

        {/* ── Scrollable body ── */}
        <ScrollView style={md.body} contentContainerStyle={{paddingBottom:36}} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">

          {/* Category */}
          <Text style={md.sectionLbl}>Categoría</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{gap:10, paddingHorizontal:20, paddingVertical:4}}>
            {(Object.entries(CATS) as [CatKey, typeof CATS[CatKey]][]).map(([k,v]) => {
              const active = cat === k;
              return (
                <TouchableOpacity key={k} onPress={()=>{Haptics.selectionAsync();setCat(k);}}>
                  {active
                    ? <LinearGradient colors={v.grad} style={[md.catChip, md.catChipActive]}>
                        <Ionicons name={v.icon} size={16} color="#fff" />
                        <Text style={[md.catChipTxt, {color:'#fff'}]}>{v.label}</Text>
                        <Ionicons name="checkmark" size={14} color="rgba(255,255,255,0.75)" />
                      </LinearGradient>
                    : <View style={md.catChip}>
                        <Ionicons name={v.icon} size={16} color="#999" />
                        <Text style={md.catChipTxt}>{v.label}</Text>
                      </View>
                  }
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {/* Reminder */}
          <Text style={md.sectionLbl}>Recordatorio</Text>
          <View style={md.dueRow}>
            <TouchableOpacity
              style={[md.dueChip, reminderAt===null && md.dueChipActive]}
              onPress={()=>{clearReminder(); Haptics.selectionAsync();}}>
              <Ionicons name="ban-outline" size={14} color={reminderAt===null?'#6C63FF':'#999'} />
              <Text style={[md.dueChipTxt, reminderAt===null && md.dueChipTxtActive]}>Sin fecha</Text>
            </TouchableOpacity>
            {QUICK.map(([lbl, offset, icon]) => {
              const isActive = reminderAt !== null && !showDatePkr &&
                (() => { const d = new Date(); d.setDate(d.getDate()+offset); return isSameDay(reminderAt, d); })();
              return (
                <TouchableOpacity key={lbl} style={[md.dueChip, isActive && md.dueChipActive]}
                  onPress={() => quickSet(offset)}>
                  <Ionicons name={icon} size={14} color={isActive?'#6C63FF':'#999'} />
                  <Text style={[md.dueChipTxt, isActive && md.dueChipTxtActive]}>{lbl}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <TouchableOpacity
            style={[md.dueChip, md.customDateChip, showDatePkr && md.dueChipActive]}
            onPress={()=>{
              setShowDatePkr(!showDatePkr);
              if (!showDatePkr && !reminderAt) { const d = new Date(); d.setHours(9,0,0,0); setReminderAt(d); }
              Haptics.selectionAsync();
            }}>
            <Ionicons name="calendar-outline" size={14} color={showDatePkr?'#6C63FF':'#999'} />
            <Text style={[md.dueChipTxt, showDatePkr && md.dueChipTxtActive]}>Elegir fecha</Text>
          </TouchableOpacity>

          {/* Date picker */}
          {showDatePkr && (
            <View style={md.pickerWrap}>
              <DateTimePicker
                value={reminderAt ?? new Date()}
                mode="date"
                display={Platform.OS==='ios' ? 'inline' : 'default'}
                onChange={onDateChange}
                minimumDate={new Date()}
                locale="es-ES"
              />
              {Platform.OS==='ios' && (
                <TouchableOpacity style={md.pickerDoneBtn}
                  onPress={()=>{ setShowDatePkr(false); setShowTimePkr(true); Haptics.selectionAsync(); }}>
                  <Text style={md.pickerDoneTxt}>Listo · elegir hora →</Text>
                </TouchableOpacity>
              )}
            </View>
          )}

          {/* Time picker — force light theme so wheels visible */}
          {!showDatePkr && showTimePkr && reminderAt && (
            <View style={[md.pickerWrap, {backgroundColor:'#ffffff'}]}>
              <Text style={md.pickerLabel}>Hora del recordatorio</Text>
              <View style={{backgroundColor:'#ffffff', borderRadius:12, overflow:'hidden'}}>
                <DateTimePicker
                  value={reminderAt}
                  mode="time"
                  display={Platform.OS==='ios' ? 'spinner' : 'default'}
                  onChange={onTimeChange}
                  minuteInterval={5}
                  locale="es-ES"
                  themeVariant="light"
                />
              </View>
            </View>
          )}

          {/* Reminder summary */}
          {reminderAt && (
            <View style={md.reminderPill}>
              <LinearGradient colors={isEdit ? ['#43E97B','#38F9D7'] : CATS[cat].grad} style={md.reminderDot}>
                <Ionicons name="notifications" size={13} color="#fff" />
              </LinearGradient>
              <Text style={md.reminderPillTxt}>{formatReminder(reminderAt)}</Text>
              <TouchableOpacity onPress={clearReminder} hitSlop={{top:8,bottom:8,left:8,right:8}}>
                <Ionicons name="close-circle" size={20} color="#ccc" />
              </TouchableOpacity>
            </View>
          )}

          {/* Repeat */}
          <View style={md.repeatHeader}>
            <View style={md.repeatLabelRow}>
              <Ionicons name="repeat-outline" size={18} color={repeatOn ? '#6C63FF' : '#aaa'} />
              <Text style={[md.sectionLbl, {marginTop:0, marginHorizontal:0, marginBottom:0}]}>Repetir</Text>
            </View>
            <TouchableOpacity
              style={[md.repeatToggle, repeatOn && md.repeatToggleOn]}
              onPress={() => { Haptics.selectionAsync(); setRepeatOn(p => !p); }}>
              <View style={[md.repeatThumb, repeatOn && md.repeatThumbOn]} />
            </TouchableOpacity>
          </View>

          {repeatOn && (
            <View style={md.repeatBody}>
              {/* Day picker */}
              <Text style={md.repeatSubLbl}>Días de la semana</Text>
              <View style={md.dayRow}>
                {(['D','L','M','X','J','V','S'] as const).map((label, idx) => {
                  const active = repeatDays.includes(idx);
                  return (
                    <TouchableOpacity key={idx}
                      style={[md.dayChip, active && md.dayChipActive]}
                      onPress={() => {
                        Haptics.selectionAsync();
                        setRepeatDays(prev => active ? prev.filter(d => d !== idx) : [...prev, idx]);
                      }}>
                      {active
                        ? <LinearGradient colors={CATS[cat].grad} style={md.dayChipGrad}>
                            <Text style={[md.dayChipTxt, md.dayChipTxtActive]}>{label}</Text>
                          </LinearGradient>
                        : <Text style={md.dayChipTxt}>{label}</Text>
                      }
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* End date toggle */}
              <TouchableOpacity
                style={md.repeatEndRow}
                onPress={() => { Haptics.selectionAsync(); setShowRepeatEnd(p => !p); if (!repeatEndDate) { const d = new Date(); d.setMonth(d.getMonth()+1); setRepeatEndDate(d); } }}>
                <Ionicons name={showRepeatEnd ? 'close-circle-outline' : 'calendar-outline'} size={16} color="#6C63FF" />
                <Text style={md.repeatEndTxt}>{showRepeatEnd ? 'Quitar fecha de fin' : 'Agregar fecha de fin (opcional)'}</Text>
              </TouchableOpacity>

              {showRepeatEnd && repeatEndDate && (
                <View style={[md.pickerWrap, {marginHorizontal:0, marginTop:8}]}>
                  <Text style={md.pickerLabel}>Repetir hasta</Text>
                  <DateTimePicker
                    value={repeatEndDate}
                    mode="date"
                    display={Platform.OS==='ios' ? 'inline' : 'default'}
                    onChange={(_e, sel) => { if (Platform.OS==='android') setShowRepeatEnd(false); if (sel) setRepeatEndDate(sel); }}
                    minimumDate={new Date()}
                    locale="es-ES"
                  />
                </View>
              )}
            </View>
          )}

          {/* Submit button */}
          <TouchableOpacity onPress={submit} activeOpacity={0.88} style={{marginHorizontal:20, marginTop:28}}>
            <LinearGradient colors={isEdit ? ['#43E97B','#38F9D7'] : CATS[cat].grad} style={md.addBtn}>
              <Ionicons name={isEdit ? 'checkmark-circle-outline' : 'add-circle-outline'} size={22} color="#fff" />
              <Text style={md.addBtnTxt}>{isEdit ? 'Guardar cambios' : 'Agregar avance'}</Text>
            </LinearGradient>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}
const md = StyleSheet.create({
  header:          { paddingTop: Platform.OS==='ios' ? STATUS_H+8 : 24, paddingBottom:28, paddingHorizontal:20 },
  topBar:          { flexDirection:'row', alignItems:'center', justifyContent:'space-between', marginBottom:20 },
  cancelBtn:       { flexDirection:'row', alignItems:'center', gap:4, width:80 },
  cancelTxt:       { fontSize:15, color:'rgba(255,255,255,0.85)', fontWeight:'600' },
  headerCenterIcon:{ width:44, height:44, borderRadius:22, backgroundColor:'rgba(255,255,255,0.18)', alignItems:'center', justifyContent:'center' },
  headerTitle:     { fontSize:26, fontWeight:'900', color:'#fff', marginBottom:16, letterSpacing:-0.5 },
  inputCard:       { backgroundColor:'#fff', borderRadius:20, padding:16, shadowColor:'#000', shadowOffset:{width:0,height:8}, shadowOpacity:0.12, shadowRadius:16, elevation:8 },
  input:           { fontSize:17, color:'#222', minHeight:72, textAlignVertical:'top', lineHeight:24 },
  body:            { flex:1, backgroundColor:'#F6F6FB' },
  sectionLbl:      { fontSize:12, fontWeight:'800', color:'#aaa', textTransform:'uppercase', letterSpacing:1, marginHorizontal:20, marginTop:22, marginBottom:10 },
  catChip:         { flexDirection:'row', alignItems:'center', gap:7, paddingHorizontal:16, paddingVertical:11, borderRadius:24, backgroundColor:'#EDEDF5', borderWidth:1.5, borderColor:'transparent' },
  catChipActive:   { shadowColor:'#6C63FF', shadowOffset:{width:0,height:4}, shadowOpacity:0.3, shadowRadius:8, elevation:4 },
  catChipTxt:      { fontSize:14, fontWeight:'700', color:'#999' },
  dueRow:          { flexDirection:'row', flexWrap:'wrap', gap:8, paddingHorizontal:20 },
  dueChip:         { flexDirection:'row', alignItems:'center', gap:6, paddingHorizontal:14, paddingVertical:10, borderRadius:22, backgroundColor:'#EDEDF5', borderWidth:1.5, borderColor:'transparent' },
  dueChipActive:   { backgroundColor:'rgba(108,99,255,0.09)', borderColor:'#6C63FF' },
  dueChipTxt:      { fontSize:13, fontWeight:'600', color:'#999' },
  dueChipTxtActive:{ color:'#6C63FF', fontWeight:'800' },
  customDateChip:  { marginTop:8, marginHorizontal:20, alignSelf:'flex-start' },
  addBtn:          { height:58, borderRadius:29, flexDirection:'row', alignItems:'center', justifyContent:'center', gap:10, shadowColor:'#6C63FF', shadowOffset:{width:0,height:8}, shadowOpacity:0.35, shadowRadius:16, elevation:8 },
  addBtnTxt:       { fontSize:18, fontWeight:'900', color:'#fff', letterSpacing:0.2 },
  pickerWrap:      { backgroundColor:'#fff', borderRadius:16, marginHorizontal:20, marginTop:12, paddingBottom:8, borderWidth:1, borderColor:'#F0F0F5' },
  pickerLabel:     { fontSize:12, fontWeight:'700', color:'#888', textTransform:'uppercase', letterSpacing:0.8, marginTop:12, marginHorizontal:16, marginBottom:4 },
  pickerDoneBtn:   { marginHorizontal:16, marginTop:4, marginBottom:8, backgroundColor:'rgba(108,99,255,0.1)', borderRadius:12, paddingVertical:10, alignItems:'center' },
  pickerDoneTxt:   { fontSize:14, fontWeight:'700', color:'#6C63FF' },
  reminderPill:    { flexDirection:'row', alignItems:'center', gap:10, marginTop:14, marginHorizontal:20, backgroundColor:'#fff', borderRadius:20, paddingHorizontal:14, paddingVertical:12, shadowColor:'#000', shadowOffset:{width:0,height:2}, shadowOpacity:0.06, shadowRadius:8, elevation:2 },
  reminderDot:     { width:32, height:32, borderRadius:16, alignItems:'center', justifyContent:'center' },
  reminderPillTxt: { fontSize:14, fontWeight:'700', color:'#444', flex:1 },
  repeatHeader:    { flexDirection:'row', alignItems:'center', justifyContent:'space-between', marginHorizontal:20, marginTop:22 },
  repeatLabelRow:  { flexDirection:'row', alignItems:'center', gap:8 },
  repeatToggle:    { width:46, height:26, borderRadius:13, backgroundColor:'#DDD', justifyContent:'center', paddingHorizontal:3 },
  repeatToggleOn:  { backgroundColor:'#6C63FF' },
  repeatThumb:     { width:20, height:20, borderRadius:10, backgroundColor:'#fff', shadowColor:'#000', shadowOffset:{width:0,height:1}, shadowOpacity:0.2, shadowRadius:2, elevation:2 },
  repeatThumbOn:   { alignSelf:'flex-end' },
  repeatBody:      { marginHorizontal:20, marginTop:14, backgroundColor:'rgba(108,99,255,0.05)', borderRadius:16, padding:16, gap:12 },
  repeatSubLbl:    { fontSize:11, fontWeight:'800', color:'#aaa', textTransform:'uppercase', letterSpacing:0.8 },
  dayRow:          { flexDirection:'row', gap:6 },
  dayChip:         { flex:1, height:38, borderRadius:12, backgroundColor:'#EDEDF5', alignItems:'center', justifyContent:'center', overflow:'hidden' },
  dayChipActive:   {},
  dayChipGrad:     { width:'100%', height:'100%', alignItems:'center', justifyContent:'center' },
  dayChipTxt:      { fontSize:13, fontWeight:'700', color:'#aaa' },
  dayChipTxtActive:{ color:'#fff' },
  repeatEndRow:    { flexDirection:'row', alignItems:'center', gap:8 },
  repeatEndTxt:    { fontSize:13, fontWeight:'600', color:'#6C63FF' },
});

// ─── Tasks Screen ─────────────────────────────────────────────────────────────
function TasksScreen({ tasks, filterTab, setFilterTab, onToggle, onDelete, onEdit, onFocus, onAddTask }:{
  tasks: Task[]; filterTab: FilterTab; setFilterTab:(f:FilterTab)=>void;
  onToggle:(id:string)=>void; onDelete:(task:Task)=>void;
  onEdit:(t:Task)=>void; onFocus:(t:Task)=>void; onAddTask:()=>void;
}) {
  const now      = new Date();
  const today    = startOfDay(now);
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);

  const filtered = tasks.filter(t => {
    const d = startOfDay(taskDate(t));
    if (filterTab === 'today')    return d.getTime() === today.getTime();
    if (filterTab === 'tomorrow') return d.getTime() === tomorrow.getTime();
    if (filterTab === 'past')     return d < today;
    return true;
  });

  // Past tasks: most recent first
  const displayTasks = filterTab === 'past'
    ? [...filtered].sort((a,b) => taskDate(b).getTime() - taskDate(a).getTime())
    : filtered;

  const TABS: [FilterTab,string][] = [['today','Hoy'],['tomorrow','Mañana'],['past','Anteriores']];

  // Category cards — only categories that have tasks in the current filter
  const catSummary = (Object.entries(CATS) as [CatKey, typeof CATS[CatKey]][]).map(([k,v]) => ({
    k, v, count: filtered.filter(t => t.category === k).length,
  })).filter(x => x.count > 0);

  return (
    <FlatList
      data={displayTasks}
      keyExtractor={i=>i.id}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{paddingBottom:20}}
      ListHeaderComponent={<>
        {/* Tab filters */}
        <View style={ts.tabsWrap}>
          {TABS.map(([f,lbl])=>(
            <TouchableOpacity key={f} onPress={()=>{Haptics.selectionAsync();setFilterTab(f);}}
              style={[ts.tab, filterTab===f && ts.tabActive]}>
              <Text style={[ts.tabTxt, filterTab===f && ts.tabTxtActive]}>{lbl}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Category summary row */}
        {catSummary.length > 0 && (
          <View>
            <Text style={ts.sectionLbl}>Categorías</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{paddingHorizontal:20,gap:12}}>
              {catSummary.map(({k,v,count})=>(
                <View key={k} style={ts.catCard}>
                  <LinearGradient colors={v.grad} style={ts.catCardGrad}>
                    <Ionicons name={v.icon} size={22} color="#fff" />
                    <Text style={ts.catCardName}>{v.label}</Text>
                    <Text style={ts.catCardCount}>Pasos {count}</Text>
                  </LinearGradient>
                </View>
              ))}
            </ScrollView>
          </View>
        )}

        <Text style={ts.sectionLbl}>Avances · {displayTasks.length}</Text>
      </>}
      ListEmptyComponent={
        <View style={ts.empty}>
          <LinearGradient colors={['rgba(108,99,255,0.08)','rgba(155,89,182,0.06)']} style={ts.emptyCard}>
            <Ionicons name="leaf" size={38} color="#8B5CF6" />
            <Text style={ts.emptyTitle}>Momento de calma</Text>
            <Text style={ts.emptyQuote}>No necesitas tenerlo todo listo ahora.{`\n`}Un pequeño paso ya es avanzar.</Text>
            {filterTab !== 'past' && (
              <TouchableOpacity style={ts.emptyBtn} onPress={()=>{ Haptics.selectionAsync(); onAddTask(); }}>
                <Text style={ts.emptyBtnTxt}>Estoy listo · agregar avance</Text>
              </TouchableOpacity>
            )}
          </LinearGradient>
        </View>
      }
      renderItem={({item,index})=>(
        <FadeIn delay={index*30}>
          <View style={{paddingHorizontal:20}}>
            <GradCard task={displayTasks[index]} onToggle={()=>onToggle(displayTasks[index].id)} onDelete={()=>onDelete(displayTasks[index])} onEdit={()=>onEdit(displayTasks[index])} onFocus={()=>onFocus(displayTasks[index])} />
          </View>
        </FadeIn>
      )}
    />
  );
}
const ts = StyleSheet.create({
  tabsWrap:     { flexDirection:'row', marginHorizontal:20, marginBottom:20, backgroundColor:'#F0F0F5', borderRadius:14, padding:4 },
  tab:          { flex:1, paddingVertical:9, borderRadius:11, alignItems:'center' },
  tabActive:    { backgroundColor:'#fff', shadowColor:'#000', shadowOffset:{width:0,height:2}, shadowOpacity:0.08, shadowRadius:6, elevation:3 },
  tabTxt:       { fontSize:13, fontWeight:'600', color:'#999' },
  tabTxtActive: { color:'#6C63FF', fontWeight:'800' },
  sectionLbl:   { fontSize:14, fontWeight:'800', color:'#555', marginHorizontal:20, marginBottom:12, textTransform:'uppercase', letterSpacing:0.5 },
  catCard:      { marginBottom:20, borderRadius:20, overflow:'hidden', shadowColor:'#000', shadowOffset:{width:0,height:4}, shadowOpacity:0.2, shadowRadius:10, elevation:5 },
  catCardGrad:  { width:rs(128), height:rs(128), borderRadius:20, padding:16, justifyContent:'flex-end' },
  catCardName:  { fontSize:15, fontWeight:'800', color:'#fff', marginTop:6 },
  catCardCount: { fontSize:11, color:'rgba(255,255,255,0.7)', fontWeight:'600' },
  empty:        { paddingHorizontal:20, paddingTop:40 },
  emptyCard:    { borderRadius:24, padding:32, alignItems:'center', gap:10 },
  emptyTitle:   { fontSize:18, fontWeight:'800', color:'#6C63FF' },
  emptyQuote:   { fontSize:13, color:'#888', textAlign:'center', lineHeight:20 },
  emptyBtn:     { marginTop:6, backgroundColor:'rgba(108,99,255,0.12)', paddingHorizontal:20, paddingVertical:10, borderRadius:20 },
  emptyBtnTxt:  { fontSize:13, fontWeight:'700', color:'#6C63FF' },
  emptyTxt:     { fontSize:16, color:'#bbb', fontWeight:'600' },
});

// ─── Bottom Nav ───────────────────────────────────────────────────────────────
function BottomNav({ active, onChange }: { active: Tab; onChange: (t: Tab) => void }) {
  const ITEMS: [Tab, keyof typeof Ionicons.glyphMap, keyof typeof Ionicons.glyphMap, string][] = [
    ['tasks',    'list',          'list-outline',          'Inicio'],
    ['calendar', 'calendar',      'calendar-outline',      'Calendario'],
    ['stats',    'bar-chart',     'bar-chart-outline',     'Logros'],
    ['notifs',   'notifications', 'notifications-outline', 'Alertas'],
  ];

  const CARD_MH  = 12;   // horizontal margin of pill card
  const TAB_W    = (W - CARD_MH * 2) / ITEMS.length;
  const activeIdx = Math.max(0, ITEMS.findIndex(([t]) => t === active));

  // Animate circle horizontal position (translateX from tab-0 base)
  const circleX = useRef(new Animated.Value(activeIdx * TAB_W)).current;
  useEffect(() => {
    Animated.spring(circleX, {
      toValue: activeIdx * TAB_W,
      useNativeDriver: true,
      tension: 200, friction: 22,
    }).start();
  }, [activeIdx]);

  // Circle base left = card left margin + half tab width - circle radius
  const circleLeft = CARD_MH + TAB_W / 2 - NAV_CR;
  // Circle sits so its center is at the top edge of the card
  const circleBottom = NAV_CARD_MB + NAV_CARD_H - NAV_CR;

  return (
    <View style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: NAV_TOTAL_H }}>

      {/* ── Floating pill card ── */}
      <View style={{
        position: 'absolute',
        bottom: NAV_CARD_MB, left: CARD_MH, right: CARD_MH,
        height: NAV_CARD_H,
        backgroundColor: '#fff',
        borderRadius: 30,
        flexDirection: 'row',
        alignItems: 'center',
        shadowColor: '#6C63FF',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.12,
        shadowRadius: 24,
        elevation: 12,
      }}>
        {ITEMS.map(([tab, , iconI, lbl]) => {
          const on = active === tab;
          return (
            <TouchableOpacity key={tab}
              style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2 }}
              onPress={() => { Haptics.selectionAsync(); onChange(tab); }}
              activeOpacity={0.7}>
              {/* Fixed-height icon area keeps all labels at same vertical position */}
              <View style={{ height: 22, alignItems: 'center', justifyContent: 'center' }}>
                {!on && <Ionicons name={iconI} size={22} color="#C0BDD8" />}
              </View>
              <Text style={[bn.lbl, on && bn.lblActive]}>{lbl}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* ── Animated active circle (floats above pill) ── */}
      <Animated.View style={{
        position: 'absolute',
        bottom: circleBottom,
        left: circleLeft,
        transform: [{ translateX: circleX }],
        width: NAV_CR * 2, height: NAV_CR * 2, borderRadius: NAV_CR,
        shadowColor: '#6C63FF',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.42,
        shadowRadius: 16,
        elevation: 14,
      }}>
        <LinearGradient colors={['#8B5CF6', '#6C63FF']} style={{
          flex: 1, borderRadius: NAV_CR, alignItems: 'center', justifyContent: 'center',
        }}>
          <Ionicons name={ITEMS[activeIdx][1]} size={24} color="#fff" />
        </LinearGradient>
      </Animated.View>

    </View>
  );
}
const bn = StyleSheet.create({
  lbl:       { fontSize: 10, color: '#C0BDD8', fontWeight: '600' },
  lblActive: { color: '#6C63FF', fontWeight: '800' },
});

// ─── Focus Session Modal ──────────────────────────────────────────────────────
type FocusStep = 'start' | 'duration' | 'timer' | 'complete';

const DURATIONS: { label: string; mins: number; icon: keyof typeof Ionicons.glyphMap }[] = [
  { label: '5m',  mins: 5,  icon: 'flash-outline' },
  { label: '10m', mins: 10, icon: 'timer-outline' },
  { label: '15m', mins: 15, icon: 'time-outline' },
  { label: '25m', mins: 25, icon: 'cafe-outline' },
  { label: '30m', mins: 30, icon: 'hourglass-outline' },
  { label: '45m', mins: 45, icon: 'rocket-outline' },
  { label: '60m', mins: 60, icon: 'trophy-outline' },
];

function FocusModal({ task, onClose, onComplete }: {
  task: Task | null; onClose: () => void; onComplete: (taskId: string) => void;
}) {
  const [step,     setStep]     = useState<FocusStep>('start');
  const [duration, setDuration] = useState(25 * 60);
  const [timeLeft, setTimeLeft] = useState(25 * 60);
  const [paused,   setPaused]   = useState(false);
  const pulseAnim      = useRef(new Animated.Value(1)).current;
  const successScale   = useRef(new Animated.Value(0.3)).current;
  const successOpacity = useRef(new Animated.Value(0)).current;
  // Track last second we updated the live notification (update every 30s)
  const lastNotifUpdate = useRef<number>(-1);

  // Reset when a new task is focused
  useEffect(() => {
    if (task) {
      setStep('start'); setDuration(25 * 60); setTimeLeft(25 * 60); setPaused(false);
      lastNotifUpdate.current = -1;
    }
  }, [task?.id]);

  // Live progress notification — post immediately when timer starts, update every 30 s
  useEffect(() => {
    if (!task) return;
    if (step === 'timer' && !paused) {
      const shouldUpdate = lastNotifUpdate.current < 0 || (lastNotifUpdate.current - timeLeft) >= 30;
      if (shouldUpdate) {
        lastNotifUpdate.current = timeLeft;
        postFocusProgressNotif(task.text, timeLeft, duration).catch(() => {});
      }
    } else if (step === 'complete' || step === 'start') {
      cancelFocusProgressNotif().catch(() => {});
      lastNotifUpdate.current = -1;
    } else if (paused) {
      cancelFocusProgressNotif().catch(() => {});
    }
  }, [step, paused, timeLeft, task, duration]);

  // Cancel notification when modal closes
  useEffect(() => {
    return () => { cancelFocusProgressNotif().catch(() => {}); };
  }, []);

  // Timer engine — clears itself when step/paused changes
  useEffect(() => {
    if (step !== 'timer' || paused) return;
    const id = setInterval(() => {
      setTimeLeft(prev => {
        if (prev <= 1) {
          setStep('complete');
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          return 0;
        }
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 1.06, duration: 150, useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 1,    duration: 150, useNativeDriver: true }),
        ]).start();
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [step, paused]);

  // Entrance animation on completion
  useEffect(() => {
    if (step === 'complete') {
      successScale.setValue(0.3); successOpacity.setValue(0);
      Animated.parallel([
        Animated.spring(successScale,   { toValue: 1, friction: 5, tension: 40, useNativeDriver: true }),
        Animated.timing(successOpacity, { toValue: 1, duration: 500, useNativeDriver: true }),
      ]).start();
    }
  }, [step]);

  const startTimer = (secs: number) => {
    setDuration(secs); setTimeLeft(secs); setPaused(false);
    lastNotifUpdate.current = -1;
    setStep('timer');
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
  };

  const togglePause = () => {
    setPaused(p => !p);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  };

  const fmt = (s: number) =>
    `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`;

  const cat      = task ? CATS[task.category] : CATS['personal'];
  const progress = duration > 0 ? (duration - timeLeft) / duration : 0;

  return (
    <Modal visible={task !== null} animationType="slide" presentationStyle="fullScreen" statusBarTranslucent>
      {task && <>

        {/* ──────────── START ──────────── */}
        {step === 'start' && (
          <LinearGradient colors={[cat.grad[0], cat.grad[1], '#1A1A2E']} style={fm.screen} start={{x:0,y:0}} end={{x:1,y:1}}>
            <View style={[fm.deco, {width:320,height:320,top:-90,right:-90,opacity:0.15}]} />
            <View style={[fm.deco, {width:200,height:200,bottom:130,left:-70,opacity:0.1}]} />
            <View style={fm.startContent}>
              <View style={fm.startIconWrap}>
                <Ionicons name={cat.icon} size={52} color="#fff" />
              </View>
              <Text style={fm.eyebrow}>Sesión de enfoque</Text>
              <Text style={fm.startH1}>¿Listo para{'\n'}comenzar?</Text>
              <View style={fm.taskPill}>
                <View style={[fm.taskDot, {backgroundColor: cat.grad[0]}]} />
                <Text style={fm.taskPillTxt} numberOfLines={3}>{task.text}</Text>
              </View>
              <Text style={fm.startHint}>Elige una duración y{'\n'}enfócate al 100%</Text>
              <TouchableOpacity style={fm.whiteBtn}
                onPress={() => { setStep('duration'); Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); }}>
                <Text style={fm.whiteBtnTxt}>¡Comenzar! →</Text>
              </TouchableOpacity>
              <TouchableOpacity style={fm.ghostBtn} onPress={onClose}>
                <Text style={fm.ghostBtnTxt}>Ahora no</Text>
              </TouchableOpacity>
            </View>
          </LinearGradient>
        )}

        {/* ──────────── DURATION ──────────── */}
        {step === 'duration' && (
          <LinearGradient colors={['#1A1A2E','#2D2D4E','#1A1A2E']} style={fm.screen}>
            <View style={[fm.deco, {width:260,height:260,top:-60,right:-60,backgroundColor:cat.grad[0],opacity:0.12}]} />
            <TouchableOpacity style={fm.backBtn} onPress={() => setStep('start')}>
              <Ionicons name="chevron-back" size={24} color="rgba(255,255,255,0.7)" />
            </TouchableOpacity>
            <View style={fm.durContent}>
              <Text style={fm.durTitle}>¿Cuánto tiempo?</Text>
              <Text style={fm.durSub}>Elige la duración de tu sesión</Text>
              <View style={fm.durGrid}>
                {DURATIONS.map(({label, mins, icon}) => {
                  const secs   = mins * 60;
                  const active = duration === secs;
                  return (
                    <TouchableOpacity key={mins} style={[fm.dChip, active && fm.dChipActive]}
                      onPress={() => { setDuration(secs); Haptics.selectionAsync(); }}>
                      {active && (
                        <LinearGradient colors={cat.grad} style={[StyleSheet.absoluteFillObject, {borderRadius:22}]} />
                      )}
                      <Ionicons name={icon} size={20} color={active?'#fff':'rgba(255,255,255,0.45)'} />
                      <Text style={[fm.dChipTxt, active && {color:'#fff'}]}>{label}</Text>
                      {mins === 25 && <Text style={fm.pomodoroMark}>🍅</Text>}
                    </TouchableOpacity>
                  );
                })}
              </View>
              <View style={fm.durSelected}>
                <Ionicons name="time-outline" size={18} color="rgba(255,255,255,0.5)" />
                <Text style={fm.durSelectedTxt}>{Math.floor(duration / 60)} minutos seleccionados</Text>
              </View>
              <TouchableOpacity style={fm.whiteBtn} onPress={() => startTimer(duration)}>
                <Text style={fm.whiteBtnTxt}>¡A enfocarse! ⚡</Text>
              </TouchableOpacity>
            </View>
          </LinearGradient>
        )}

        {/* ──────────── TIMER ──────────── */}
        {step === 'timer' && (
          <LinearGradient colors={['#0D0D1A', cat.grad[0] + '55', '#0D0D1A']} style={fm.screen} start={{x:0.5,y:0}} end={{x:0.5,y:1}}>
            <View style={[fm.deco, {width:400,height:400,top:-100,left:-100,backgroundColor:cat.grad[0],opacity:0.07}]} />
            <View style={fm.timerContent}>
              <Text style={fm.timerTaskName} numberOfLines={2}>{task.text}</Text>
              <Animated.View style={[fm.timerRing, {borderColor: cat.grad[0] + '90', transform:[{scale:pulseAnim}]}]}>
                <LinearGradient colors={['#1A1A2E','#0D0D1A']} style={fm.timerInner}>
                  <Ionicons name={cat.icon} size={26} color={cat.grad[0]} style={{marginBottom:6}} />
                  <Text style={[fm.timerDigits, {color: cat.grad[0]}]}>{fmt(timeLeft)}</Text>
                  <Text style={fm.timerSubLbl}>{paused ? '⏸ En pausa' : 'restantes'}</Text>
                </LinearGradient>
              </Animated.View>
              <View style={fm.progressTrack}>
                <View style={[fm.progressFill, {
                  width: `${Math.round(progress * 100)}%` as any,
                  backgroundColor: cat.grad[0],
                }]} />
              </View>
              <Text style={fm.progressPct}>{Math.round(progress * 100)}% completado</Text>
              <View style={fm.timerActions}>
                <TouchableOpacity style={fm.stopChip}
                  onPress={() => { setStep('duration'); setPaused(false); Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); }}>
                  <Ionicons name="stop-outline" size={20} color="rgba(255,255,255,0.55)" />
                  <Text style={fm.stopChipTxt}>Terminar antes</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={togglePause}>
                  <LinearGradient colors={cat.grad} style={fm.pauseBtn}>
                    <Ionicons name={paused ? 'play' : 'pause'} size={30} color="#fff" />
                  </LinearGradient>
                </TouchableOpacity>
              </View>
            </View>
          </LinearGradient>
        )}

        {/* ──────────── COMPLETE ──────────── */}
        {step === 'complete' && (
          <LinearGradient colors={['#0A2E1A','#0D5C2E','#1A7A40']} style={fm.screen}>
            <View style={[fm.deco, {width:360,height:360,top:-90,right:-90,backgroundColor:'#43E97B',opacity:0.1}]} />
            <View style={[fm.deco, {width:240,height:240,bottom:110,left:-80,backgroundColor:'#38F9D7',opacity:0.08}]} />
            <View style={fm.completeContent}>
              <Animated.View style={{transform:[{scale:successScale}], opacity:successOpacity}}>
                <LinearGradient colors={['#43E97B','#38F9D7']} style={fm.completeIcon}>
                  <Ionicons name="checkmark" size={52} color="#fff" />
                </LinearGradient>
              </Animated.View>
              <Text style={{fontSize:44, marginTop:-4}}>🎉</Text>
              <Text style={fm.completeH1}>¡Felicidades!</Text>
              <Text style={fm.completeSub}>Has completado tu sesión{'\n'}de enfoque</Text>
              <View style={fm.completeCard}>
                <Text style={fm.completeCardTask}>"{task.text}"</Text>
                <View style={fm.completeStats}>
                  <View style={fm.completeStat}>
                    <Ionicons name="time-outline" size={15} color="#43E97B" />
                    <Text style={fm.completeStatTxt}>{Math.floor(duration / 60)} min enfocado</Text>
                  </View>
                  <View style={fm.completeStat}>
                    <Ionicons name="flash-outline" size={15} color="#43E97B" />
                    <Text style={fm.completeStatTxt}>¡Sesión completa!</Text>
                  </View>
                </View>
              </View>
              <Text style={fm.completeQ}>¿Qué deseas hacer?</Text>
              <TouchableOpacity style={{width:'100%'}}
                onPress={() => { setStep('duration'); Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); }}>
                <LinearGradient colors={['#43E97B','#38F9D7']} style={fm.completePrimary}>
                  <Ionicons name="refresh" size={20} color="#fff" />
                  <Text style={fm.completePrimaryTxt}>Seguir enfocado</Text>
                </LinearGradient>
              </TouchableOpacity>
              <TouchableOpacity style={fm.completeSecondary}
                onPress={() => { onComplete(task.id); onClose(); }}>
                <Ionicons name="checkmark-circle-outline" size={20} color="rgba(255,255,255,0.75)" />
                <Text style={fm.completeSecondaryTxt}>Finalizar y marcar como hecha</Text>
              </TouchableOpacity>
            </View>
          </LinearGradient>
        )}

      </>}
    </Modal>
  );
}

const fm = StyleSheet.create({
  screen:              { flex: 1 },
  deco:                { position:'absolute', borderRadius:999, backgroundColor:'#fff' },
  eyebrow:             { fontSize:12, color:'rgba(255,255,255,0.65)', fontWeight:'700', textTransform:'uppercase', letterSpacing:1.8, marginBottom:10 },
  whiteBtn:            { backgroundColor:'rgba(255,255,255,0.95)', paddingHorizontal:52, paddingVertical:18, borderRadius:32, marginBottom:14, shadowColor:'#000', shadowOffset:{width:0,height:8}, shadowOpacity:0.22, shadowRadius:16 },
  whiteBtnTxt:         { fontSize:17, fontWeight:'900', color:'#1A1A2E' },
  ghostBtn:            { paddingHorizontal:24, paddingVertical:12 },
  ghostBtnTxt:         { fontSize:15, color:'rgba(255,255,255,0.5)', fontWeight:'600' },
  backBtn:             { position:'absolute', top:Platform.OS==='ios'?56:28, left:20, width:46, height:46, alignItems:'center', justifyContent:'center', backgroundColor:'rgba(255,255,255,0.08)', borderRadius:23, zIndex:10 },
  // ── Start
  startContent:        { flex:1, alignItems:'center', justifyContent:'center', paddingHorizontal:32, paddingTop:Platform.OS==='ios'?60:24 },
  startIconWrap:       { width:108, height:108, borderRadius:54, backgroundColor:'rgba(255,255,255,0.18)', alignItems:'center', justifyContent:'center', marginBottom:24 },
  startH1:             { fontSize:38, fontWeight:'900', color:'#fff', textAlign:'center', lineHeight:46, marginBottom:28 },
  taskPill:            { backgroundColor:'rgba(255,255,255,0.12)', borderRadius:20, padding:20, width:'100%', flexDirection:'row', gap:14, alignItems:'flex-start', marginBottom:24, borderWidth:1, borderColor:'rgba(255,255,255,0.18)' },
  taskDot:             { width:10, height:10, borderRadius:5, marginTop:5 },
  taskPillTxt:         { fontSize:15, color:'#fff', fontWeight:'600', flex:1, lineHeight:22 },
  startHint:           { fontSize:14, color:'rgba(255,255,255,0.55)', textAlign:'center', lineHeight:20, marginBottom:44 },
  // ── Duration
  durContent:          { flex:1, paddingHorizontal:24, paddingTop:Platform.OS==='ios'?120:80, alignItems:'center' },
  durTitle:            { fontSize:32, fontWeight:'900', color:'#fff', textAlign:'center', marginBottom:8 },
  durSub:              { fontSize:15, color:'rgba(255,255,255,0.5)', textAlign:'center', marginBottom:36 },
  durGrid:             { flexDirection:'row', flexWrap:'wrap', justifyContent:'center', gap:12, marginBottom:28 },
  dChip:               { width:90, height:90, borderRadius:22, alignItems:'center', justifyContent:'center', gap:6, backgroundColor:'rgba(255,255,255,0.06)', borderWidth:1, borderColor:'rgba(255,255,255,0.1)', overflow:'hidden' },
  dChipActive:         { borderColor:'transparent' },
  dChipTxt:            { fontSize:17, fontWeight:'800', color:'rgba(255,255,255,0.45)' },
  pomodoroMark:        { position:'absolute', top:5, right:7, fontSize:9 },
  durSelected:         { flexDirection:'row', gap:8, alignItems:'center', marginBottom:36, backgroundColor:'rgba(255,255,255,0.06)', paddingHorizontal:22, paddingVertical:12, borderRadius:20 },
  durSelectedTxt:      { fontSize:14, color:'rgba(255,255,255,0.55)', fontWeight:'600' },
  // ── Timer
  timerContent:        { flex:1, alignItems:'center', justifyContent:'center', paddingHorizontal:24, gap:20 },
  timerTaskName:       { fontSize:16, fontWeight:'700', color:'rgba(255,255,255,0.65)', textAlign:'center', paddingHorizontal:20, lineHeight:22 },
  timerRing:           { width:234, height:234, borderRadius:117, borderWidth:3, alignItems:'center', justifyContent:'center', backgroundColor:'rgba(255,255,255,0.03)' },
  timerInner:          { width:214, height:214, borderRadius:107, alignItems:'center', justifyContent:'center' },
  timerDigits:         { fontSize:54, fontWeight:'900', letterSpacing:-2 },
  timerSubLbl:         { fontSize:13, color:'rgba(255,255,255,0.4)', fontWeight:'600', marginTop:4 },
  progressTrack:       { width:'78%', height:5, backgroundColor:'rgba(255,255,255,0.1)', borderRadius:3, overflow:'hidden' },
  progressFill:        { height:5, borderRadius:3 },
  progressPct:         { fontSize:12, color:'rgba(255,255,255,0.4)', fontWeight:'700' },
  timerActions:        { flexDirection:'row', alignItems:'center', gap:36, marginTop:8 },
  pauseBtn:            { width:74, height:74, borderRadius:37, alignItems:'center', justifyContent:'center' },
  stopChip:            { alignItems:'center', gap:6, paddingHorizontal:16, paddingVertical:12, backgroundColor:'rgba(255,255,255,0.06)', borderRadius:20 },
  stopChipTxt:         { fontSize:12, color:'rgba(255,255,255,0.5)', fontWeight:'700' },
  // ── Complete
  completeContent:     { flex:1, alignItems:'center', justifyContent:'center', paddingHorizontal:32, gap:14 },
  completeIcon:        { width:104, height:104, borderRadius:52, alignItems:'center', justifyContent:'center' },
  completeH1:          { fontSize:42, fontWeight:'900', color:'#fff', textAlign:'center' },
  completeSub:         { fontSize:16, color:'rgba(255,255,255,0.6)', textAlign:'center', lineHeight:23 },
  completeCard:        { width:'100%', backgroundColor:'rgba(255,255,255,0.07)', borderRadius:24, padding:20, borderWidth:1, borderColor:'rgba(255,255,255,0.1)', marginVertical:6 },
  completeCardTask:    { fontSize:14, color:'rgba(255,255,255,0.75)', fontWeight:'600', textAlign:'center', marginBottom:14, fontStyle:'italic', lineHeight:20 },
  completeStats:       { flexDirection:'row', justifyContent:'center', gap:28 },
  completeStat:        { flexDirection:'row', alignItems:'center', gap:6 },
  completeStatTxt:     { fontSize:13, color:'rgba(255,255,255,0.6)', fontWeight:'600' },
  completeQ:           { fontSize:13, color:'rgba(255,255,255,0.45)', fontWeight:'700', textTransform:'uppercase', letterSpacing:1.2 },
  completePrimary:     { height:58, borderRadius:29, flexDirection:'row', alignItems:'center', justifyContent:'center', gap:10 },
  completePrimaryTxt:  { fontSize:17, fontWeight:'900', color:'#fff' },
  completeSecondary:   { flexDirection:'row', alignItems:'center', gap:8, paddingHorizontal:24, paddingVertical:14 },
  completeSecondaryTxt:{ fontSize:14, color:'rgba(255,255,255,0.65)', fontWeight:'600' },
});

// ─── Level-up Modal ───────────────────────────────────────────────────────────
function LevelUpModal({ level, visible, onClose }: { level: number; visible: boolean; onClose: () => void }) {
  const scale = useRef(new Animated.Value(0)).current;
  const COLORS = ['#6C63FF','#FA709A','#FEE140','#43E97B','#4FACFE','#F953C6'];
  const particles = useRef(
    Array.from({ length: 14 }, (_, i) => ({
      x: new Animated.Value(0), y: new Animated.Value(0), op: new Animated.Value(1),
      color: COLORS[i % COLORS.length], size: 6 + (i % 5),
    }))
  ).current;

  useEffect(() => {
    if (!visible) return;
    scale.setValue(0);
    particles.forEach(p => { p.x.setValue(0); p.y.setValue(0); p.op.setValue(1); });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    Animated.spring(scale, { toValue: 1, tension: 80, friction: 8, useNativeDriver: true }).start();
    particles.forEach((p, i) => {
      const angle = (i / particles.length) * Math.PI * 2;
      const dist  = 55 + (i % 3) * 25;
      Animated.parallel([
        Animated.timing(p.x, { toValue: Math.cos(angle) * dist, duration: 700, useNativeDriver: true }),
        Animated.timing(p.y, { toValue: Math.sin(angle) * dist - 30, duration: 700, useNativeDriver: true }),
        Animated.sequence([Animated.delay(350), Animated.timing(p.op, { toValue: 0, duration: 350, useNativeDriver: true })]),
      ]).start();
    });
    const t = setTimeout(onClose, 2800);
    return () => clearTimeout(t);
  }, [visible]);

  if (!visible) return null;
  return (
    <Modal transparent animationType="fade" visible={visible} onRequestClose={onClose}>
      <View style={lv.overlay}>
        <View style={lv.box}>
          {particles.map((p, i) => (
            <Animated.View key={i} style={[lv.particle, {
              backgroundColor: p.color, width: p.size, height: p.size, borderRadius: p.size / 2,
              transform: [{ translateX: p.x }, { translateY: p.y }], opacity: p.op,
            }]} />
          ))}
          <Animated.View style={[{ alignItems:'center' }, { transform: [{ scale }] }]}>
            <LinearGradient colors={['#FEE140','#F9CA24']} style={lv.trophyWrap}>
              <Ionicons name="trophy" size={46} color="#fff" />
            </LinearGradient>
            <Text style={lv.title}>¡Nivel {level}!</Text>
            <Text style={lv.sub}>Seguiste adelante.{'\n'}Eso siempre cuenta.</Text>
          </Animated.View>
          <TouchableOpacity style={lv.btn} onPress={onClose}>
            <Text style={lv.btnTxt}>¡Genial!</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}
const lv = StyleSheet.create({
  overlay:    { flex:1, backgroundColor:'rgba(0,0,0,0.55)', alignItems:'center', justifyContent:'center' },
  box:        { backgroundColor:'#fff', borderRadius:28, padding:36, alignItems:'center', width:290, overflow:'visible' },
  particle:   { position:'absolute', top:'40%', left:'50%' },
  trophyWrap: { width:84, height:84, borderRadius:24, alignItems:'center', justifyContent:'center', marginBottom:14, shadowColor:'#FEE140', shadowOffset:{width:0,height:4}, shadowOpacity:0.5, shadowRadius:12, elevation:6 },
  title:      { fontSize:30, fontWeight:'900', color:'#6C63FF', textAlign:'center', marginBottom:8 },
  sub:        { fontSize:15, color:'#666', textAlign:'center', lineHeight:22, marginBottom:24 },
  btn:        { backgroundColor:'#6C63FF', paddingHorizontal:32, paddingVertical:14, borderRadius:22 },
  btnTxt:     { color:'#fff', fontWeight:'800', fontSize:15 },
});

// ─── Phrase Modal ─────────────────────────────────────────────────────────────
function PhraseModal({ visible, phrase, onClose }: { visible: boolean; phrase: string; onClose: () => void }) {
  const iconScale   = useRef(new Animated.Value(0)).current;
  const bodyOpacity = useRef(new Animated.Value(0)).current;
  const bodyTY      = useRef(new Animated.Value(24)).current;

  useEffect(() => {
    if (!visible) return;
    iconScale.setValue(0); bodyOpacity.setValue(0); bodyTY.setValue(24);
    Animated.sequence([
      Animated.delay(240),
      Animated.parallel([
        Animated.spring(iconScale,   { toValue:1, tension:80, friction:7, useNativeDriver:true }),
        Animated.timing(bodyOpacity, { toValue:1, duration:380, useNativeDriver:true }),
        Animated.spring(bodyTY,      { toValue:0, tension:80, friction:10, useNativeDriver:true }),
      ]),
    ]).start();
  }, [visible]);

  return (
    <Modal transparent animationType="slide" visible={visible} onRequestClose={onClose}>
      <TouchableOpacity style={ph.overlay} activeOpacity={1} onPress={onClose}>
        <View style={ph.sheet}>
          <LinearGradient colors={['#6C63FF','#9B59B6']} style={ph.top}>
            {/* Decorative rings */}
            <View style={ph.ring1} pointerEvents="none" />
            <View style={ph.ring2} pointerEvents="none" />
            <Animated.View style={{ transform:[{ scale: iconScale }], zIndex:2 }}>
              <LinearGradient colors={['rgba(255,255,255,0.25)','rgba(255,255,255,0.1)']} style={ph.iconCircle}>
                <Ionicons name="leaf" size={44} color="#fff" />
              </LinearGradient>
            </Animated.View>
            <Animated.Text style={[ph.topLabel, { opacity: bodyOpacity }]}>Momento de calma</Animated.Text>
          </LinearGradient>
          <Animated.View style={[ph.body, { opacity: bodyOpacity, transform:[{ translateY: bodyTY }] }]}>
            <Ionicons name="chatbubble-ellipses-outline" size={22} color="#6C63FF" style={{ alignSelf:'flex-start', marginBottom:8, opacity:0.5 }} />
            <Text style={ph.quote}>{phrase}</Text>
            <View style={ph.actions}>
              <TouchableOpacity style={ph.btn} onPress={onClose}>
                <Ionicons name="checkmark-circle" size={20} color="#fff" />
                <Text style={ph.btnTxt}>Lo tengo presente</Text>
              </TouchableOpacity>
            </View>
          </Animated.View>
        </View>
      </TouchableOpacity>
    </Modal>
  );
}
const ph = StyleSheet.create({
  overlay:    { flex:1, backgroundColor:'rgba(0,0,0,0.5)', justifyContent:'flex-end' },
  sheet:      { backgroundColor:'#fff', borderTopLeftRadius:32, borderTopRightRadius:32, overflow:'hidden', paddingBottom: Platform.OS==='ios'?34:20 },
  top:        { paddingTop:36, paddingBottom:28, alignItems:'center', position:'relative', overflow:'hidden' },
  ring1:      { position:'absolute', width:220, height:220, borderRadius:110, borderWidth:1, borderColor:'rgba(255,255,255,0.15)', top:-60, right:-40 },
  ring2:      { position:'absolute', width:140, height:140, borderRadius:70, borderWidth:1, borderColor:'rgba(255,255,255,0.1)', bottom:-30, left:-20 },
  iconCircle: { width:88, height:88, borderRadius:28, alignItems:'center', justifyContent:'center' },
  topLabel:   { marginTop:12, fontSize:13, color:'rgba(255,255,255,0.8)', fontWeight:'700', letterSpacing:0.5 },
  body:       { padding:28, alignItems:'center' },
  quote:      { fontSize:17, fontWeight:'600', color:'#333', textAlign:'center', lineHeight:27, marginBottom:28 },
  actions:    { flexDirection:'row' },
  btn:        { flexDirection:'row', alignItems:'center', gap:8, backgroundColor:'#6C63FF', paddingHorizontal:28, paddingVertical:14, borderRadius:22 },
  btnTxt:     { color:'#fff', fontWeight:'800', fontSize:15 },
});

// ─── Main App ─────────────────────────────────────────────────────────────────
// ─── App Splash Screen ───────────────────────────────────────────────────────
function AppSplash({ onDone }: { onDone: () => void }) {
  const logoScale   = useRef(new Animated.Value(0.6)).current;
  const logoOpacity = useRef(new Animated.Value(0)).current;
  const textOpacity = useRef(new Animated.Value(0)).current;
  const textTY      = useRef(new Animated.Value(20)).current;
  const tagOpacity  = useRef(new Animated.Value(0)).current;
  const fadeOut     = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    Animated.sequence([
      // 1. Logo bounces in
      Animated.parallel([
        Animated.spring(logoScale,   { toValue: 1,   tension: 70, friction: 7, useNativeDriver: true }),
        Animated.timing(logoOpacity, { toValue: 1,   duration: 350, useNativeDriver: true }),
      ]),
      // 2. App name slides up
      Animated.delay(120),
      Animated.parallel([
        Animated.timing(textOpacity, { toValue: 1, duration: 320, useNativeDriver: true }),
        Animated.spring(textTY,      { toValue: 0, tension: 80, friction: 10, useNativeDriver: true }),
      ]),
      // 3. Tagline fades in
      Animated.timing(tagOpacity, { toValue: 1, duration: 400, useNativeDriver: true }),
      // 4. Hold
      Animated.delay(900),
      // 5. Fade out whole screen
      Animated.timing(fadeOut, { toValue: 0, duration: 500, useNativeDriver: true }),
    ]).start(() => onDone());
  }, []);

  return (
    <Animated.View style={[sp.container, { opacity: fadeOut }]}>
      <LinearGradient colors={['#0F0C29', '#1e1760', '#0F0C29']} style={StyleSheet.absoluteFill} />
      {/* Glow rings */}
      <View style={sp.ring1} pointerEvents="none" />
      <View style={sp.ring2} pointerEvents="none" />
      {/* Logo icon */}
      <Animated.View style={{ transform: [{ scale: logoScale }], opacity: logoOpacity }}>
        <LinearGradient colors={['#8B5CF6', '#6C63FF']} style={sp.iconBox}>
          {/* Sheen */}
          <View style={sp.iconSheen} pointerEvents="none" />
          {/* Checkmark */}
          <View style={sp.checkContainer} pointerEvents="none">
            <View style={sp.checkStroke1} />
            <View style={sp.checkStroke2} />
          </View>
          {/* Task list bullets */}
          <View style={sp.bulletsRow} pointerEvents="none">
            <View style={sp.bullet} />
            <View style={sp.bulletLine} />
          </View>
        </LinearGradient>
      </Animated.View>
      {/* App name */}
      <Animated.Text style={[sp.appName, { opacity: textOpacity, transform: [{ translateY: textTY }] }]}>
        Mindful Tasks
      </Animated.Text>
      {/* Tagline */}
      <Animated.Text style={[sp.tagline, { opacity: tagOpacity }]}>
        Organiza tu mente. Un paso a la vez.
      </Animated.Text>
    </Animated.View>
  );
}
const sp = StyleSheet.create({
  container:      { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', zIndex: 9999 },
  ring1:          { position:'absolute', width: W*1.4, height: W*1.4, borderRadius: W*0.7, borderWidth:1, borderColor:'rgba(108,99,255,0.18)', top: -W*0.3 },
  ring2:          { position:'absolute', width: W*0.9, height: W*0.9, borderRadius: W*0.45, borderWidth:1, borderColor:'rgba(108,99,255,0.12)', bottom: -W*0.1, right: -W*0.2 },
  iconBox:        { width: 128, height: 128, borderRadius: 30, alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
                    shadowColor: '#6C63FF', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.6, shadowRadius: 24, elevation: 16 },
  iconSheen:      { position:'absolute', top:0, left:0, right:0, height:64, backgroundColor:'rgba(255,255,255,0.12)', borderTopLeftRadius:30, borderTopRightRadius:30 },
  checkContainer: { position:'absolute', top:28, left:24 },
  checkStroke1:   { position:'absolute', width:26, height:6, backgroundColor:'white', borderRadius:3,
                    transform:[{rotate:'-45deg'},{translateX:0},{translateY:20}] },
  checkStroke2:   { position:'absolute', width:52, height:6, backgroundColor:'white', borderRadius:3,
                    transform:[{rotate:'40deg'},{translateX:14},{translateY:10}] },
  bulletsRow:     { position:'absolute', bottom:22, left:18, flexDirection:'row', alignItems:'center', gap:6 },
  bullet:         { width:8, height:8, borderRadius:4, backgroundColor:'rgba(255,255,255,0.80)' },
  bulletLine:     { width:52, height:6, borderRadius:3, backgroundColor:'rgba(255,255,255,0.80)' },
  appName:        { marginTop:28, fontSize:32, fontWeight:'900', color:'#ffffff', letterSpacing:0.5 },
  tagline:        { marginTop:10, fontSize:14, color:'rgba(255,255,255,0.50)', fontWeight:'400', letterSpacing:0.3 },
});

// ─── Profile Modal ────────────────────────────────────────────────────────────
function ProfileModal({ visible, profile, onSave, onClose }: {
  visible: boolean; profile: Profile; onSave: (p: Profile) => void; onClose: () => void;
}) {
  const [name,     setName]     = useState(profile.name);
  const [photoUri, setPhotoUri] = useState<string | null>(profile.photoUri);
  useEffect(() => {
    if (visible) { setName(profile.name); setPhotoUri(profile.photoUri); }
  }, [visible, profile]);

  const pickPhoto = async () => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Permiso necesario', 'Activa el acceso a tus fotos en Configuración para elegir una foto de perfil.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true, aspect: [1, 1], quality: 0.8,
    });
    if (!result.canceled) setPhotoUri(result.assets[0].uri);
  };

  const takePhoto = async () => {
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Permiso necesario', 'Activa el acceso a la cámara en Configuración para tomar tu foto de perfil.');
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      allowsEditing: true, aspect: [1, 1], quality: 0.8,
    });
    if (!result.canceled) setPhotoUri(result.assets[0].uri);
  };

  return (
    <Modal visible={visible} animationType="slide" transparent presentationStyle="overFullScreen">
      <View style={pf.overlay}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{width:'100%'}}>
          <View style={pf.sheet}>
            <View style={pf.handle} />
            <Text style={pf.title}>Tu perfil</Text>
            <Text style={pf.subtitle}>Personaliza cómo apareces en la app</Text>

            {/* Avatar */}
            <View style={pf.avatarWrap}>
              {photoUri
                ? <Image source={{ uri: photoUri }} style={pf.avatarImg} />
                : <LinearGradient colors={['rgba(108,99,255,0.12)','rgba(155,89,182,0.08)']} style={pf.avatarPlaceholder}>
                    <Ionicons name="person" size={46} color="#6C63FF" />
                  </LinearGradient>
              }
              <View style={pf.photoBtns}>
                <TouchableOpacity style={pf.photoBtn} onPress={pickPhoto} activeOpacity={0.8}>
                  <Ionicons name="images-outline" size={18} color="#6C63FF" />
                  <Text style={pf.photoBtnTxt}>Galería</Text>
                </TouchableOpacity>
                <TouchableOpacity style={pf.photoBtn} onPress={takePhoto} activeOpacity={0.8}>
                  <Ionicons name="camera-outline" size={18} color="#6C63FF" />
                  <Text style={pf.photoBtnTxt}>Cámara</Text>
                </TouchableOpacity>
                {photoUri && (
                  <TouchableOpacity style={pf.photoBtn} onPress={() => setPhotoUri(null)} activeOpacity={0.8}>
                    <Ionicons name="trash-outline" size={18} color="#EF4444" />
                    <Text style={[pf.photoBtnTxt, {color:'#EF4444'}]}>Quitar</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>

            {/* Name */}
            <View style={pf.field}>
              <Text style={pf.label}>¿Cómo te llamas?</Text>
              <TextInput
                style={pf.input}
                value={name}
                onChangeText={setName}
                placeholder="Tu nombre o apodo"
                placeholderTextColor="#C0BDD8"
                maxLength={30}
                returnKeyType="done"
              />
            </View>

            <TouchableOpacity
              style={pf.saveBtn}
              activeOpacity={0.9}
              onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); onSave({ name: name.trim(), photoUri }); onClose(); }}
            >
              <LinearGradient colors={['#6C63FF','#9B59B6']} style={pf.saveBtnGrad}>
                <Ionicons name="checkmark" size={20} color="#fff" />
                <Text style={pf.saveBtnTxt}>Guardar</Text>
              </LinearGradient>
            </TouchableOpacity>
            <TouchableOpacity style={pf.cancelBtn} onPress={onClose}>
              <Text style={pf.cancelBtnTxt}>Cancelar</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}
const pf = StyleSheet.create({
  overlay:           { flex:1, backgroundColor:'rgba(0,0,0,0.45)', justifyContent:'flex-end' },
  sheet:             { backgroundColor:'#fff', borderTopLeftRadius:28, borderTopRightRadius:28, paddingHorizontal:28, paddingTop:16, paddingBottom:40 },
  handle:            { width:40, height:4, borderRadius:2, backgroundColor:'#E0E0E0', alignSelf:'center', marginBottom:20 },
  title:             { fontSize:24, fontWeight:'900', color:'#222', textAlign:'center' },
  subtitle:          { fontSize:13, color:'#aaa', textAlign:'center', marginBottom:24, marginTop:4 },
  avatarWrap:        { alignItems:'center', marginBottom:24, gap:16 },
  avatarImg:         { width:100, height:100, borderRadius:50, borderWidth:3, borderColor:'#6C63FF' },
  avatarPlaceholder: { width:100, height:100, borderRadius:50, alignItems:'center', justifyContent:'center' },
  photoBtns:         { flexDirection:'row', gap:10, flexWrap:'wrap', justifyContent:'center' },
  photoBtn:          { flexDirection:'row', alignItems:'center', gap:6, backgroundColor:'rgba(108,99,255,0.08)', paddingHorizontal:14, paddingVertical:8, borderRadius:20 },
  photoBtnTxt:       { fontSize:13, fontWeight:'700', color:'#6C63FF' },
  field:             { marginBottom:20 },
  label:             { fontSize:14, fontWeight:'700', color:'#444', marginBottom:8 },
  input:             { backgroundColor:'#F6F6FB', borderRadius:14, padding:14, fontSize:16, color:'#222', borderWidth:1, borderColor:'#E8E8F0' },
  saveBtn:           { borderRadius:16, overflow:'hidden', marginBottom:12 },
  saveBtnGrad:       { flexDirection:'row', alignItems:'center', justifyContent:'center', gap:8, paddingVertical:15 },
  saveBtnTxt:        { fontSize:16, fontWeight:'800', color:'#fff' },
  cancelBtn:         { alignItems:'center', paddingVertical:10 },
  cancelBtnTxt:      { fontSize:14, color:'#aaa', fontWeight:'600' },
});

export default function App() {
  const [showSplash,   setShowSplash]   = useState(true);
  const [tasks,        setTasks]        = useState<Task[]>([]);
  const [tab,          setTab]          = useState<Tab>('tasks');
  const [filterTab,    setFilterTab]    = useState<FilterTab>('today');
  const [showAdd,      setShowAdd]      = useState(false);
  const [prefillDate,  setPrefillDate]  = useState<number|undefined>(undefined);
  const [focusTask,    setFocusTask]    = useState<Task | null>(null);
  const [editTask,     setEditTask]     = useState<Task | undefined>(undefined);
  const [weather,      setWeather]      = useState<WeatherInfo | null>(null);
  const [rewards,      setRewards]      = useState<RewardsData>(DEFAULT_REWARDS);
  const [showLevelUp,  setShowLevelUp]  = useState(false);
  const [levelUpNum,   setLevelUpNum]   = useState(1);
  const [showPhrase,   setShowPhrase]   = useState(false);
  const [curPhrase,    setCurPhrase]    = useState('');
  const [profile,      setProfile]      = useState<Profile>(DEFAULT_PROFILE);
  const [showProfile,  setShowProfile]  = useState(false);
  const tasksRef       = useRef<Task[]>([]);
  const pendingLevelUp = useRef<number | null>(null);

  // Keep ref in sync so notification listener always has latest tasks
  useEffect(() => { tasksRef.current = tasks; }, [tasks]);

  // Listen for notification taps → open focus session (foreground / background)
  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener(response => {
      const taskId = response.notification.request.content.data?.taskId as string | undefined;
      if (!taskId) return;
      const found = tasksRef.current.find(t => t.id === taskId && !t.completed);
      if (found) setFocusTask(found);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    // Cold-start: app launched by tapping a notification
    Notifications.getLastNotificationResponseAsync().then(response => {
      if (!response) return;
      const taskId = response.notification.request.content.data?.taskId as string | undefined;
      if (!taskId) return;
      const found = tasksRef.current.find(t => t.id === taskId && !t.completed);
      if (found) setFocusTask(found);
    });

    AsyncStorage.getItem(KEY).then(d => {
      if (!d) return;
      setTasks((JSON.parse(d) as Partial<Task>[]).map(t => ({
        id: t.id ?? Date.now().toString(), text: t.text ?? '',
        completed: t.completed ?? false, createdAt: t.createdAt ?? Date.now(),
        category: t.category ?? 'personal', dueDate: t.dueDate,
      })));
    });
    AsyncStorage.getItem(REWARDS_KEY).then(d => {
      const r: RewardsData = d ? { ...DEFAULT_REWARDS, ...JSON.parse(d) } : DEFAULT_REWARDS;
      setRewards(r);
      const TWO_HOURS = 2 * 60 * 60 * 1000;
      if (Date.now() - r.lastPhraseTs > TWO_HOURS) {
        const phrase = OCD_PHRASES[Math.floor(Math.random() * OCD_PHRASES.length)];
        setCurPhrase(phrase);
        setTimeout(() => setShowPhrase(true), 1200);
      }
    });
    AsyncStorage.getItem(PROFILE_KEY).then(d => {
      if (d) setProfile({ ...DEFAULT_PROFILE, ...JSON.parse(d) });
    });
    requestNotifPerms();
    fetchWeather().then(w => setWeather(w));
  }, []);

  useEffect(() => { AsyncStorage.setItem(KEY, JSON.stringify(tasks)); }, [tasks]);
  useEffect(() => { AsyncStorage.setItem(REWARDS_KEY, JSON.stringify(rewards)); }, [rewards]);
  useEffect(() => { AsyncStorage.setItem(PROFILE_KEY, JSON.stringify(profile)); }, [profile]);

  // Flush any pending level-up modal
  useEffect(() => {
    if (pendingLevelUp.current !== null) {
      const lvl = pendingLevelUp.current;
      pendingLevelUp.current = null;
      setTimeout(() => { setLevelUpNum(lvl); setShowLevelUp(true); }, 500);
    }
  }, [rewards]);

  const awardXP = useCallback((amount: number, taskId?: string, isFocus = false) => {
    setRewards(prev => {
      const newXp    = prev.xp + amount;
      const newIds   = taskId && !prev.completedTaskIds.includes(taskId)
                       ? [...prev.completedTaskIds, taskId] : prev.completedTaskIds;
      const todayK   = dayKey();
      const newLog   = { ...prev.dailyLog, [todayK]: (prev.dailyLog[todayK] ?? 0) + 1 };
      const newFocus = isFocus ? prev.focusSessions + 1 : prev.focusSessions;
      const updated: RewardsData = { ...prev, xp: newXp, completedTaskIds: newIds, dailyLog: newLog, focusSessions: newFocus };
      const newBadgeIds = checkNewBadges(updated);
      if (newBadgeIds.length > 0) updated.unlockedBadges = [...prev.unlockedBadges, ...newBadgeIds];
      const oldLevel = calcLevel(prev.xp);
      const newLevel = calcLevel(newXp);
      if (newLevel > oldLevel && newLevel > prev.lastLevelShown) {
        updated.lastLevelShown = newLevel;
        pendingLevelUp.current = newLevel;
      }
      return updated;
    });
  }, []);

  const addTask = useCallback(async (data: Omit<Task,'id'|'createdAt'|'completed'>) => {
    const baseId = Date.now().toString();
    const now = Date.now();

    if (data.repeat && data.repeat.days.length > 0 && data.dueDate) {
      // Pre-create all occurrences so calendar dots appear on every repeat day
      const repeatGroupId = baseId;
      const startDate = new Date(data.dueDate);
      const endMs = data.repeat.endDate ?? (now + 90 * 24 * 60 * 60 * 1000);
      const hours = startDate.getHours();
      const mins  = startDate.getMinutes();
      const instances: Task[] = [];
      const cur = new Date(startDate);
      cur.setHours(hours, mins, 0, 0);
      let idx = 0;
      while (cur.getTime() <= endMs) {
        if (data.repeat.days.includes(cur.getDay())) {
          const id = idx === 0 ? baseId : `${baseId}_${idx}`;
          instances.push({ ...data, id, createdAt: now, completed: false, dueDate: cur.getTime(), repeatGroupId, notifId: undefined });
          idx++;
        }
        cur.setDate(cur.getDate() + 1);
      }
      const withNotifs = await Promise.all(instances.map(async t => {
        const notifId = await scheduleTaskNotif(t);
        return notifId ? { ...t, notifId } : t;
      }));
      setTasks(p => [...withNotifs.reverse(), ...p]);
      return;
    }

    // No repeat: single task
    const task: Task = { ...data, id: baseId, createdAt: now, completed: false };
    const notifId = await scheduleTaskNotif(task);
    const taskWithNotif = notifId ? { ...task, notifId } : task;
    setTasks(p => [taskWithNotif, ...p]);
  }, []);

  const updateTask = useCallback(async (id: string, data: Omit<Task,'id'|'createdAt'|'completed'>) => {
    await cancelTaskNotif(id);
    const baseTask: Task = { ...data, id, createdAt: Date.now(), completed: false };
    const notifId = await scheduleTaskNotif(baseTask);
    setTasks(p => p.map(t => {
      if (t.id !== id) return t;
      return { ...t, ...data, notifId: notifId ?? undefined };
    }));
  }, []);

  const toggle = useCallback((id: string) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setTasks(p => {
      const task = p.find(t => t.id === id);
      if (task && !task.completed) awardXP(XP_PER_TASK, id);
      return p.map(t => t.id === id ? { ...t, completed: !t.completed } : t);
    });
  }, [awardXP]);

  const del = useCallback(async (id: string) => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    const task = tasksRef.current.find(t => t.id === id);
    await cancelTaskNotif(id, task?.notifId);
    setTasks(p => p.filter(t => t.id !== id));
  }, []);

  const delRepeatGroup = useCallback(async (repeatGroupId: string, fromDate: number) => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    const toDelete = tasksRef.current.filter(t => t.repeatGroupId === repeatGroupId && (t.dueDate ?? 0) >= fromDate);
    await Promise.all(toDelete.map(t => cancelTaskNotif(t.id, t.notifId)));
    setTasks(p => p.filter(t => !(t.repeatGroupId === repeatGroupId && (t.dueDate ?? 0) >= fromDate)));
  }, []);

  const askDel = useCallback((task: Task) => {
    const isRepeat = !!(task.repeat || task.repeatGroupId);
    if (isRepeat) {
      Alert.alert(
        'Eliminar avance',
        `"${task.text}"`,
        [
          { text: 'Cancelar', style: 'cancel' },
          { text: 'Solo este', onPress: () => del(task.id) },
          { text: 'Este y todos los siguientes', style: 'destructive', onPress: () => {
            const groupId = task.repeatGroupId ?? task.id;
            delRepeatGroup(groupId, task.dueDate ?? task.createdAt);
          }},
        ]
      );
    } else {
      Alert.alert('Eliminar avance', `¿Eliminar "${task.text}"?`, [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Eliminar', style: 'destructive', onPress: () => del(task.id) },
      ]);
    }
  }, [del, delRepeatGroup]);

  const completeFocusTask = useCallback(async (id: string) => {
    const task = tasksRef.current.find(t => t.id === id);
    await cancelTaskNotif(id, task?.notifId);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    awardXP(XP_PER_FOCUS, id, true);
    setTasks(p => p.map(t => t.id === id ? { ...t, completed: true } : t));
  }, [awardXP]);

  const closePhrase = useCallback(() => {
    setShowPhrase(false);
    setRewards(prev => ({ ...prev, lastPhraseTs: Date.now() }));
  }, []);

  const now      = new Date();
  const greetBase = now.getHours() < 12 ? 'Buenos días' : now.getHours() < 19 ? 'Buenas tardes' : 'Buenas noches';
  const greeting  = profile.name ? `${greetBase}, ${profile.name}` : greetBase;
  const todayTasks = tasks.filter(t => !t.completed && t.dueDate && isSameDay(new Date(t.dueDate), now));
  const DAYS_LONG = ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
  const dateStr  = `${DAYS_LONG[now.getDay()]}, ${now.getDate()} de ${MONTHS_ES[now.getMonth()]}`;
  // Responsive banner paddingTop: respects notch on all iPhone models + Android
  const bannerPT = STATUS_H + 20;

  const openEdit = useCallback((task: Task) => {
    setEditTask(task);
    setShowAdd(true);
  }, []);

  const handleAdd = useCallback(async (data: Omit<Task,'id'|'createdAt'|'completed'>) => {
    if (editTask) {
      await updateTask(editTask.id, data);
      setEditTask(undefined);
    } else {
      await addTask(data);
    }
  }, [editTask, addTask, updateTask]);

  const closeAdd = useCallback(() => {
    setShowAdd(false);
    setEditTask(undefined);
    setPrefillDate(undefined);
  }, []);

  return (
    <View style={{flex:1, backgroundColor:'#F6F6FB'}}>
      <StatusBar style="light" />
      {showSplash && <AppSplash onDone={() => setShowSplash(false)} />}

      {/* Header banner (only on tasks tab) */}
      {tab === 'tasks' && (
        <LinearGradient colors={['#6C63FF','#9B59B6']} style={[app.banner, {paddingTop: bannerPT}]}>
          <View style={app.bannerInner}>
            <View style={{flex:1}}>
              <Text style={app.bannerGreeting} numberOfLines={1} adjustsFontSizeToFit>
                {greeting} <Ionicons name="hand-right" size={rs(16)} color="#fff" />
              </Text>
              <Text style={app.bannerDate}>{dateStr}</Text>
              <View style={app.bannerPill}>
                <Ionicons
                  name={todayTasks.length > 0 ? 'time-outline' : 'checkmark-circle-outline'}
                  size={12}
                  color="rgba(255,255,255,0.90)"
                />
                <Text style={app.bannerPillTxt}>
                  {todayTasks.length > 0
                    ? `${todayTasks.length} pendiente${todayTasks.length===1?'':'s'} hoy`
                    : '¡Todo al día por hoy!'}
                </Text>
              </View>
            </View>
            <View style={{alignItems:'center', gap:6}}>
              <TouchableOpacity
                style={app.avatar}
                onPress={() => { Haptics.selectionAsync(); setShowProfile(true); }}
                activeOpacity={0.85}
              >
                {profile.photoUri
                  ? <Image source={{ uri: profile.photoUri }} style={app.avatarImg} />
                  : <Ionicons name="person" size={rs(20)} color="#6C63FF" />
                }
              </TouchableOpacity>
              {weather && (
                <View style={app.weatherPill}>
                  <Ionicons name={weather.icon} size={13} color="#fff" />
                  <Text style={app.weatherTxt}>{weather.temp}°C</Text>
                </View>
              )}
            </View>
          </View>
          {/* Decorative waves */}
          <View style={app.wave1} /><View style={app.wave2} />
        </LinearGradient>
      )}

      {/* Screen content */}
      <View style={{flex:1}}>
        {tab === 'tasks' && (
          <TasksScreen tasks={tasks} filterTab={filterTab} setFilterTab={setFilterTab} onToggle={toggle} onDelete={askDel} onEdit={openEdit} onFocus={(t)=>setFocusTask(t)} onAddTask={()=>{ setPrefillDate(undefined); setShowAdd(true); }} />
        )}
        {tab === 'calendar' && (
          <CalendarScreen tasks={tasks} onAddForDay={(ts)=>{ setPrefillDate(ts); setShowAdd(true); }} onFocus={(t)=>setFocusTask(t)} onDelete={askDel} />
        )}
        {tab === 'stats' && <RewardsScreen rewards={rewards} />}
        {tab === 'notifs' && <NotifsScreen tasks={tasks} onFocus={(t)=>setFocusTask(t)} onDelete={askDel} />}
      </View>

      {/* FAB */}
      {(tab==='tasks'||tab==='calendar') && (
        <TouchableOpacity style={app.fab} onPress={()=>{ Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); setPrefillDate(undefined); setShowAdd(true); }} activeOpacity={0.85}>
          <LinearGradient colors={['#6C63FF','#9B59B6']} style={app.fabGrad}>
            <Ionicons name="add" size={28} color="#fff" />
          </LinearGradient>
        </TouchableOpacity>
      )}

      <BottomNav active={tab} onChange={setTab} />

      <AddModal visible={showAdd} onClose={closeAdd} onAdd={handleAdd} prefillDate={prefillDate} editTask={editTask} />
      <FocusModal task={focusTask} onClose={()=>setFocusTask(null)} onComplete={completeFocusTask} />
      <LevelUpModal level={levelUpNum} visible={showLevelUp} onClose={()=>setShowLevelUp(false)} />
      <PhraseModal visible={showPhrase} phrase={curPhrase} onClose={closePhrase} />
      <ProfileModal
        visible={showProfile}
        profile={profile}
        onSave={p => setProfile(p)}
        onClose={() => setShowProfile(false)}
      />
    </View>
  );
}

const app = StyleSheet.create({
  // paddingTop injected inline via bannerPT (responsive to device)
  banner:       { paddingBottom: rvs(20), paddingHorizontal:20, overflow:'hidden', position:'relative' },
  bannerInner:  { flexDirection:'row', alignItems:'flex-start', justifyContent:'space-between', zIndex:2 },
  bannerGreeting:{ fontSize:rs(20), fontWeight:'800', color:'#fff', marginBottom:2 },
  bannerDate:   { fontSize:rs(12), color:'rgba(255,255,255,0.75)', fontWeight:'600', marginBottom:rvs(8) },
  bannerSub:    { fontSize:rs(12), color:'rgba(255,255,255,0.75)', fontWeight:'500' },
  bannerPill:   { flexDirection:'row', alignItems:'center', gap:5, alignSelf:'flex-start', backgroundColor:'rgba(255,255,255,0.18)', paddingHorizontal:10, paddingVertical:4, borderRadius:20 },
  bannerPillTxt:{ fontSize:rs(11), color:'rgba(255,255,255,0.95)', fontWeight:'700' },
  avatar:       { width:rs(46), height:rs(46), borderRadius:rs(23), backgroundColor:'#fff', alignItems:'center', justifyContent:'center', overflow:'hidden' },
  avatarImg:    { width:rs(46), height:rs(46), borderRadius:rs(23) },
  weatherPill:  { flexDirection:'row', alignItems:'center', gap:4, backgroundColor:'rgba(255,255,255,0.18)', paddingHorizontal:9, paddingVertical:4, borderRadius:12 },
  weatherTxt:   { fontSize:rs(11), color:'#fff', fontWeight:'700' },
  wave1:        { position:'absolute', width:180, height:180, borderRadius:90,  backgroundColor:'rgba(255,255,255,0.07)', right:-30, bottom:-70 },
  wave2:        { position:'absolute', width:120, height:120, borderRadius:60,  backgroundColor:'rgba(255,255,255,0.05)', right:60, bottom:-40 },
  fab:          { position:'absolute', right:24, bottom: NAV_TOTAL_H + 8, zIndex:99, borderRadius:30, shadowColor:'#6C63FF', shadowOffset:{width:0,height:8}, shadowOpacity:0.4, shadowRadius:16, elevation:8 },
  fabGrad:      { width:58, height:58, borderRadius:29, alignItems:'center', justifyContent:'center' },
});
