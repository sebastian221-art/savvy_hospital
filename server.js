require('dotenv').config();
const express   = require('express');
const http      = require('http');
const WebSocket = require('ws');
const twilio    = require('twilio');
const axios     = require('axios');
const path      = require('path');
const fs        = require('fs');

const app    = express();
const server = http.createServer(app);
const wss    = new WebSocket.Server({ server, path: '/ws' });

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

const CFG = {
  twilioSid:   process.env.TWILIO_ACCOUNT_SID,
  twilioToken: process.env.TWILIO_AUTH_TOKEN,
  twilioPhone: process.env.TWILIO_PHONE_NUMBER,
  elApiKey:    process.env.ELEVENLABS_API_KEY,
  elVoiceId:   process.env.ELEVENLABS_VOICE_ID,
  groqKey:     process.env.GROQ_API_KEY,
  baseUrl:     process.env.BASE_URL,
  doctorPhone:   process.env.DOCTOR_PHONE   || 'whatsapp:+573154559242', // Sebastián = doctor
  myPhone:       process.env.MY_WHATSAPP   || 'whatsapp:+573154559242',
  patientPhone:  process.env.PATIENT_PHONE || 'whatsapp:+573112553835', // Jefa = paciente demo
  sandboxFrom:   'whatsapp:+14155238886',
};

console.log('── CONFIG ──────────────────────────────');
console.log('Twilio SID:  ', CFG.twilioSid  ? CFG.twilioSid.slice(0,10)+'...'  : '❌ FALTA');
console.log('EL API Key:  ', CFG.elApiKey   ? CFG.elApiKey.slice(0,10)+'...'   : '❌ FALTA');
console.log('EL Voice ID: ', CFG.elVoiceId  ? CFG.elVoiceId.slice(0,8)+'...'  : '❌ FALTA');
console.log('Groq Key:    ', CFG.groqKey    ? CFG.groqKey.slice(0,10)+'...'    : '❌ FALTA');
console.log('Base URL:    ', CFG.baseUrl    || '❌ FALTA');
console.log('────────────────────────────────────────');

const dashboardClients  = new Set();
const callConversations = new Map();
const waConversations   = new Map();
const pendingResponses  = new Map();
const activeCalls       = new Map();
const droppedCalls      = new Map();
const callPatientCache  = new Map();
const emptySTTCount     = new Map(); // Contador de STTs vacíos por llamada

const audio = { greeting: null, bridge: [] };

const DOCTOR_CATALOG = {
  'Medicina General':    { doctores:['Doctor Diego Alejandro Gómez'], dias:['lunes','martes','miércoles','jueves','viernes'], horarios:['7:00am','8:00am','9:00am','10:00am','11:00am','2:00pm','3:00pm'], sede:'Hospital, Carrera 5 # 9-102' },
  'Odontología':         { doctores:['Doctora Martha Lucía Chávez'], dias:['lunes','martes','miércoles','jueves','viernes'], horarios:['7:00am','8:00am','9:00am','10:00am','2:00pm','3:00pm'], sede:'CES, Avenida Santander (al lado de la cárcel)' },
  'Medicina Interna':    { doctores:['Doctora Julieta Rueda'], dias:['lunes','martes','miércoles','jueves','viernes'], horarios:['8:00am','9:00am','10:00am','11:00am'], sede:'CES, Avenida Santander (al lado de la cárcel)' },
  'Dermatología':        { doctores:['Doctora Mayra Alejandra Alcántara'], dias:['lunes','miércoles','viernes'], horarios:['8:00am','9:00am','10:00am','11:00am'], sede:'CES, Avenida Santander (al lado de la cárcel)' },
  'Cirugía General':     { doctores:['Doctor José Tomás Muñoz'], dias:['martes','jueves'], horarios:['7:00am','8:00am','9:00am','10:00am'], sede:'Hospital, Carrera 5 # 9-102' },
  'Cardiología':         { doctores:['Doctor Froilan Alberto Rincón'], dias:['jueves','viernes','sábado','lunes'], horarios:['8:00am','9:00am','10:00am','11:00am','2:00pm'], sede:'Hospital, Carrera 5 # 9-102' },
  'Otorrinolaringología':{ doctores:['Especialista en Otorrinolaringología'], dias:['martes','jueves'], horarios:['8:00am','9:00am','10:00am'], sede:'Hospital, Carrera 5 # 9-102' },
  'Gastroenterología':   { doctores:['Especialista en Gastroenterología'], dias:['lunes','miércoles'], horarios:['8:00am','9:00am','10:00am','11:00am'], sede:'Hospital, Carrera 5 # 9-102' },
  'Neumología':          { doctores:['Especialista en Neumología'], dias:['miércoles','viernes'], horarios:['8:00am','9:00am','10:00am'], sede:'Centro Comercial el Puente, Edificio Administrativo, Piso 4' },
  'Pediatría':           { doctores:['Pediatra'], dias:['lunes','martes','miércoles','jueves','viernes'], horarios:['7:00am','8:00am','9:00am','10:00am','2:00pm'], sede:'CES, Avenida Santander (al lado de la cárcel)' },
  'Fonoaudiología':      { doctores:['Fonoaudiólogo'], dias:['lunes','martes','miércoles','jueves','viernes'], horarios:['8:00am','9:00am','10:00am','11:00am'], sede:'Hospital, Carrera 5 # 9-102' },
  'Nutrición':           { doctores:['Nutricionista'], dias:['lunes','jueves'], horarios:['9:00am','10:00am','11:00am'], sede:'CES, Avenida Santander (al lado de la cárcel)' },
};

const DIAS_NOMBRES  = ['domingo','lunes','martes','miércoles','jueves','viernes','sábado'];
const MESES_NOMBRES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];

const availability = {};
Object.keys(DOCTOR_CATALOG).forEach(k => availability[k] = true);

const waitingList       = [];
const realAppointments  = []; // Citas reales agendadas en llamadas
const cuposAbiertos     = {}; // {esp: {total, hora, fecha, timestamp}}
let doctorPendingSpecialty = null;
let doctorCuposContext = null; // {especialidad, totalAbiertos, abiertosEn, horaApertura}
let doctorPhone = CFG.doctorPhone;

const simulatedAppointments = [
  { nombre:'Sebastián Mora', phone:CFG.patientPhone, especialidad:'Medicina General', doctor:'Doctor Diego Alejandro Gómez', fecha:'sábado 7 de junio de 2026', hora:'08:00 AM', sede:'Hospital, Carrera 5 # 9-102' },
  { nombre:'Rosa Elvira Duarte', phone:CFG.patientPhone, especialidad:'Cardiología', doctor:'Especialista en Cardiología', fecha:'lunes 9 de junio de 2026', hora:'10:00 AM', sede:'Hospital, Carrera 5 # 9-102' },
];

const STT_HINTS = 'cédula,cedula,Sanitas,Coosalud,Famisanar,Nueva EPS,Sura,Compensar,cardiología,medicina general,medicina interna,pediatría,odontología,dermatología,cirugía general,gastroenterología,neumología,otorrinolaringología,nutrición,fonoaudiología,Diego Gómez,Martha Chávez,Julieta Rueda,Mayra Alcántara,José Muñoz,agendar,confirmar,cancelar,reagendar,disponibilidad';

const delay = ms => new Promise(r => setTimeout(r, ms));

const LOG_FILE = path.join(__dirname, 'savvy_logs.txt');
function writeLog(line) {
  const stamp = new Date().toLocaleTimeString('es-CO', {hour:'2-digit',minute:'2-digit',second:'2-digit'});
  try { fs.appendFileSync(LOG_FILE, '['+stamp+'] '+line+'\n'); } catch {}
}

function broadcast(event, data) {
  if (event === 'log' && data?.msg)          writeLog('['+((data.cls||'info').toUpperCase())+'] '+data.msg);
  else if (event === 'patient_spoke' && data?.text) writeLog('[STT '+Math.round((data.confidence||0)*100)+'%] "'+data.text+'"');
  else if (event === 'bot_speaking' && data?.text)  writeLog('[SAVVY] "'+(data.text||'').substring(0,100)+'"');
  else if (event === 'call_started') {
    const sep = '─'.repeat(55);
    writeLog(sep); writeLog('LLAMADA INICIADA — '+(data.from||'')); writeLog(sep);
    console.log('\n'+sep+'\n📞 LLAMADA — '+(data.from||'')+' — '+new Date().toLocaleTimeString('es-CO')+'\n'+sep);
  } else if (event === 'call_ended' || event === 'call_dropped') {
    writeLog('LLAMADA '+event.toUpperCase()+'\n');
  }
  const msg = JSON.stringify({ event, data, ts: Date.now() });
  dashboardClients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(msg); });
}

function digitByDigit(numStr) {
  const words = {'0':'cero','1':'uno','2':'dos','3':'tres','4':'cuatro','5':'cinco','6':'seis','7':'siete','8':'ocho','9':'nueve'};
  return String(numStr).replace(/\D/g,'').split('').map(d => words[d]||d).join(' ');
}
function formatCedulaForSpeech(ced) { return digitByDigit(String(ced).replace(/\D/g,'')); }

function prepareForSpeech(text) {
  let t = (text||'')
    .replace(/Dr\./gi,'Doctor').replace(/Dra\./gi,'Doctora')
    .replace(/\bEPS\b/g,'E P S').replace(/\bIPS\b/g,'I P S')
    .replace(/HSG-\d+/gi,'').replace(/Ref\.?:?\s*[A-Z0-9\-]+/gi,'')
    .replace(/[✓✅❌🏥📋🔔⚙️📞💬⚠️🩺]/g,'').replace(/\*/g,'')
    .replace(/¿/g,'').replace(/¡/g,'')  // ElevenLabs trunca el primer fonema con estos
    .replace(/\n+/g,'. ').replace(/\s{2,}/g,' ').trim();
  t = t.replace(/\b(\d[\d ]{4,9}\d)\b/g, m => digitByDigit(m));
  return t;
}

function detectIntent(text) {
  const t = text.toLowerCase();
  if (/hasta luego|adios|adiós|no gracias.*adiós|me tengo que ir/.test(t)) return 'DESPEDIDA';
  if (/\b(agend|cita|turno|reserv|quiero ver|disponibilidad)\b/.test(t))    return 'AGENDAR';
  if (/confirmar|confirmo|confirma|confirme|\basist|voy a ir|si voy/.test(t)) return 'CONFIRMAR';
  if (/cancelar|cancelo|cancela|\bno voy|no puedo asistir|no asist/.test(t)) return 'CANCELAR';
  if (/\b(reagend|cambi|otro dia|otro horario|mover|posterg)\b/.test(t))     return 'REAGENDAR';
  return 'CONSULTA';
}

function detectEspecialidad(text) {
  const t = text.toLowerCase();
  const map = {
    'Medicina General':     ['medicina general','medico general','medica general','consulta general','gomez','gómez','med gen'],
    'Medicina Interna':     ['medicina interna','internista','julieta','rueda'],
    'Dermatología':         ['dermato','piel','acne','lunar','dermatolog','alcantara','alcántara'],
    'Cirugía General':      ['cirugia','cirugía','cirujano','muñoz','munoz','tomás','tomas'],
    'Cardiología':          ['cardio','corazon','corazón','cardiolog'],
    'Otorrinolaringología': ['otorrino','oido','oído','nariz','garganta','ent'],
    'Gastroenterología':    ['gastro','estomago','estómago','intestino','colon','digestivo'],
    'Neumología':           ['neumo','pulmon','pulmón','respiracion','asma'],
    'Pediatría':            ['pediatria','pediatra','niño','niña','bebe','bebé','infancia'],
    'Fonoaudiología':       ['fonoaudio','habla','lenguaje'],
    'Odontología':          ['odonto','diente','dental','muela','boca','chávez','chavez','martha','odontolog'],
    'Nutrición':            ['nutricion','nutricionista','dieta','peso','alimentacion'],
  };
  // Retornar la especialidad mencionada PRIMERO en el texto
  const found = [];
  for (const [esp, kws] of Object.entries(map)) {
    for (const kw of kws) {
      const idx = t.indexOf(kw);
      if (idx !== -1) { found.push({esp, idx}); break; }
    }
  }
  if (found.length > 0) { found.sort((a,b) => a.idx - b.idx); return found[0].esp; }
  if (/\bmedico\b|\bmedica\b|\bconsulta\b|\bmedicina\b/.test(t)) return 'Medicina General';
  return null;
}

function getWaitlistPosition(esp) { return waitingList.filter(p => p.especialidad === esp).length; }

function addToWaitlist(data) {
  const pos = getWaitlistPosition(data.especialidad) + 1;
  waitingList.push({...data, timestamp:new Date(), position:pos});
  broadcast('waitlist_update', {list:waitingList, total:waitingList.length});
  broadcast('log', {cls:'amber', msg:'Lista de espera: '+data.nombre+' — '+data.especialidad+' · posición '+pos});
  if (pos === 1 && doctorPhone) {
    const waitersCount = getWaitlistPosition(data.especialidad);
    const msg = '🏥 *Hospital Regional de San Gil*\n\n'+
      '👩‍⚕️ Estimada Doctora,\n\n'+
      'Le informo que la agenda de *'+data.especialidad+'* ha agotado todos sus cupos disponibles.\n\n'+
      '📋 *Estado actual:*\n'+
      '• Cupos disponibles: *0*\n'+
      '• Pacientes en lista de espera: *'+waitersCount+'*\n\n'+
      'Para mantener una atención óptima, ¿podría habilitar nuevos horarios? Por favor respóndame con las fechas y horas de su disponibilidad.\n\n'+
      '_Savvy está listo para notificar a los pacientes en espera tan pronto confirme._ 🙏\n\n'+
      '_Savvy · Hospital Regional de San Gil_';
    sendWA(doctorPhone, msg).catch(e => console.error('notify error:', e.message));
    doctorPendingSpecialty = data.especialidad;
    broadcast('log', {cls:'gen', msg:'Doctora notificada automáticamente ✓'});
    broadcast('sim', {step:'doctor_notified', especialidad:data.especialidad});
  }
  return pos;
}

async function sendWA(to, body) {
  try {
    const client = twilio(CFG.twilioSid, CFG.twilioToken);
    await client.messages.create({ from:CFG.sandboxFrom, to, body });
    broadcast('log', {cls:'success', msg:'WhatsApp → '+to.replace('whatsapp:','')+' ✓'});
  } catch (e) {
    console.error('sendWA error:', e.message);
    broadcast('log', {cls:'cost', msg:'WA error: '+e.message});
  }
}

function formatFecha(date) { return DIAS_NOMBRES[date.getDay()]+' '+date.getDate()+' de '+MESES_NOMBRES[date.getMonth()]; }

function getTodayColombia() {
  // Forzar timezone de Bogota (UTC-5) para fechas correctas
  const now = new Date();
  const bogotaStr = now.toLocaleDateString('en-CA', {timeZone:'America/Bogota'});
  // bogotaStr = "YYYY-MM-DD"
  const [y, m, d] = bogotaStr.split('-').map(Number);
  return new Date(y, m-1, d); // Fecha local correcta en Colombia
}

function generateAvailableSlots(esp, excludeDay) {
  const cat = DOCTOR_CATALOG[esp]; if (!cat) return [];
  const slots = [];

  // ── FECHAS DEMO FIJAS: jueves 5 jun, viernes 6 jun, sábado 7 jun, lunes 9 jun ──
  // Calculadas dinámicamente: próximo jueves, viernes, sábado, lunes desde hoy
  const today = getTodayColombia();
  const DEMO_DAYS = ['jueves','viernes','sábado','lunes']; // orden de presentación

  for (const targetDay of DEMO_DAYS) {
    if (slots.length >= 3) break;
    if (excludeDay && targetDay === excludeDay) continue;

    // Encontrar la próxima fecha que coincida con este día
    for (let d = 1; d <= 10; d++) {
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + d);
      const dayName = DIAS_NOMBRES[date.getDay()];
      if (dayName !== targetDay) continue;

      const fechaStr = formatFecha(date);
      if (!fechaStr.startsWith(dayName)) continue;

      const hora = cat.horarios[slots.length % cat.horarios.length];
      const sede = cat.sede || 'Hospital Regional de San Gil';
      slots.push({ doctor: cat.doctores[0], dia: dayName, fecha: fechaStr, hora, sede });
      break;
    }
  }
  return slots;
}
function slotsToText(slots) { return slots.map((s,i) => (i+1)+'. '+s.doctor+' — '+s.dia+' '+s.fecha+' a las '+s.hora+(s.sede?' — '+s.sede:'')).join('\n'); }

async function withRetry(fn, attempts=3, baseDelay=600, label='') {
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); }
    catch (err) {
      const isLast = i === attempts-1;
      console.error('⚠️ '+label+' intento '+(i+1)+'/'+attempts+': '+err.message);
      if (isLast) throw err;
      await delay(baseDelay * Math.pow(2, i));
    }
  }
}

function audioExists(url) {
  if (!url) return false;
  try { const fn = url.split('/audio/')[1]; if (!fn) return false; return fs.existsSync(path.join(__dirname,'public','audio',fn)); } catch { return false; }
}
function cleanOldAudios() {
  try {
    const dir = path.join(__dirname,'public','audio'); if (!fs.existsSync(dir)) return;
    const cutoff = Date.now() - 2*60*60*1000;
    let del = 0;
    fs.readdirSync(dir).forEach(f => { try { const fp=path.join(dir,f); if(fs.statSync(fp).mtimeMs < cutoff){fs.unlinkSync(fp);del++;} } catch {} });
    if (del > 0) console.log('🧹 '+del+' audios viejos eliminados');
  } catch {}
}

const CACHE_PHRASES = {};
const FALLBACK_RESPONSES = {
  AGENDAR:   '¿Me puede dar su nombre completo, número de cédula, EPS y teléfono por favor?',
  CONFIRMAR: 'Con mucho gusto confirmo su cita. ¿Me da su número de cédula por favor?',
  CANCELAR:  'Entendido, procedo a cancelar su cita. ¿Me da su nombre y número de cédula por favor?',
  REAGENDAR: 'Por supuesto, le ayudo a reagendar. ¿Me da su nombre y número de cédula por favor?',
  CONSULTA:  '¿En qué le puedo colaborar?',
  NINGUNA:   'Disculpe, ¿podría repetir su solicitud por favor?',
};

async function generateSpeech(text) {
  let clean = prepareForSpeech(text);
  if (!clean) return null;
  if (CACHE_PHRASES[clean] && audioExists(CACHE_PHRASES[clean])) {
    broadcast('log', {cls:'cached', msg:'ElevenLabs: usando caché ✓'});
    return CACHE_PHRASES[clean];
  }
  broadcast('log', {cls:'gen', msg:'ElevenLabs: sintetizando ('+clean.length+' chars)...'});
  try {
    const url = await withRetry(async () => {
      const res = await axios({
        method:'POST', url:'https://api.elevenlabs.io/v1/text-to-speech/'+CFG.elVoiceId,
        headers:{'xi-api-key':CFG.elApiKey,'Content-Type':'application/json'},
        data:{ text:clean, model_id:'eleven_turbo_v2_5', voice_settings:{stability:0.55,similarity_boost:0.85,style:0.15,use_speaker_boost:true} },
        responseType:'arraybuffer', timeout:20000,
      });
      const filename = 'audio_'+Date.now()+'.mp3';
      const dir = path.join(__dirname,'public','audio');
      fs.mkdirSync(dir,{recursive:true});
      fs.writeFileSync(path.join(dir,filename), res.data);
      return CFG.baseUrl+'/audio/'+filename;
    }, 2, 800, 'ElevenLabs');
    CACHE_PHRASES[clean] = url;
    broadcast('log', {cls:'success', msg:'ElevenLabs: voz lista ✓'});
    return url;
  } catch (err) {
    console.error('🔴 ElevenLabs ERROR:', err.message);
    broadcast('log', {cls:'cost', msg:'ElevenLabs error — usando voz de respaldo'});
    return null;
  }
}

async function callGroq(messages, jsonMode=true) {
  broadcast('log', {cls:'info', msg:'Groq · Llama 3: procesando...'});
  writeLog('[GROQ] Llamando API...');
  try {
    const result = await withRetry(async () => {
      const res = await axios.post(
        'https://api.groq.com/openai/v1/chat/completions',
        { model:'llama-3.3-70b-versatile', messages, max_tokens:400, temperature:0.3 },
        { headers:{Authorization:'Bearer '+CFG.groqKey,'Content-Type':'application/json'}, timeout:12000 }
      );
      return res.data.choices[0].message.content;
    }, 3, 600, 'Groq');
    if (!jsonMode) return result;
    try { const m = result.match(/\{[\s\S]*\}/); return JSON.parse(m[0]); }
    catch { return {respuesta:result, accion:'NINGUNA', datos:{}, extracciones:[], log:''}; }
  } catch (err) {
    console.error('🔴 GROQ ERROR:', err.message);
    broadcast('log', {cls:'cost', msg:'Groq error — respaldo local'});
    if (!jsonMode) return 'Disculpe, ¿podría repetir por favor?';
    const lastMsg = messages.filter(m=>m.role==='user').pop()?.content||'';
    const intent = detectIntent(lastMsg);
    return { respuesta:FALLBACK_RESPONSES[intent]||FALLBACK_RESPONSES.NINGUNA, accion:'NINGUNA', datos:{}, extracciones:[], log:'fallback' };
  }
}

async function simulateProcess(accion, datos) {
  const ref = 'HSG-'+new Date().getFullYear()+'-'+Math.floor(1000+Math.random()*8999);
  if (datos.cedula) {
    await delay(300);
    broadcast('log', {cls:'info', msg:'Salud360: buscando cédula '+datos.cedula+'...'});
    broadcast('sim', {step:'salud360_search', cedula:datos.cedula});
    await delay(700);
    broadcast('log', {cls:'success', msg:'Salud360: paciente encontrado · historia activa ✓'});
    broadcast('sim', {step:'salud360_found', nombre:datos.nombre||'Paciente', cedula:datos.cedula});
  }
  if (datos.eps) {
    await delay(300);
    broadcast('log', {cls:'info', msg:'Portal '+datos.eps+': autenticando...'});
    broadcast('sim', {step:'eps_login', eps:datos.eps});
    await delay(600);
    broadcast('log', {cls:'success', msg:datos.eps+': afiliación vigente · régimen contributivo ✓'});
    broadcast('sim', {step:'eps_found', eps:datos.eps});
    if (datos.especialidad) { await delay(200); broadcast('log', {cls:'success', msg:datos.eps+': '+datos.especialidad+' autorizada ✓'}); }
  }
  if (accion==='AGENDAR' && datos.especialidad) {
    await delay(300);
    broadcast('log', {cls:'info', msg:'Salud360: consultando agenda — '+datos.especialidad+'...'});
    broadcast('sim', {step:'check_availability', especialidad:datos.especialidad});
    await delay(600);
    broadcast('log', {cls:'success', msg:'Agenda: horarios disponibles ✓'});
    await delay(400); broadcast('sim', {step:'booking'});
    await delay(500); broadcast('log', {cls:'success', msg:'Cita agendada · Referencia '+ref+' ✓'});
    broadcast('sim', {step:'booked', ref, especialidad:datos.especialidad});
  }
  if (accion==='CONFIRMAR') {
    await delay(400); broadcast('log', {cls:'info', msg:'Salud360: localizando cita...'});
    await delay(600); broadcast('log', {cls:'success', msg:'Asistencia confirmada · '+ref+' ✓'});
    broadcast('sim', {step:'confirmed', ref});
  }
  if (accion==='CANCELAR') {
    await delay(400); broadcast('log', {cls:'info', msg:'Salud360: procesando cancelación...'});
    await delay(600); broadcast('log', {cls:'success', msg:'Cita cancelada · cupo liberado ✓'});
    broadcast('sim', {step:'cancelled', ref});
  }
  if (accion==='REAGENDAR') {
    await delay(400); broadcast('log', {cls:'info', msg:'Salud360: buscando disponibilidad alternativa...'});
    broadcast('sim', {step:'check_availability', especialidad:datos.especialidad});
    await delay(600); broadcast('log', {cls:'success', msg:'Cita reagendada · '+ref+' ✓'});
    broadcast('sim', {step:'booked', ref, especialidad:datos.especialidad});
  }
  if (accion==='ESPERA_DATOS') {
    broadcast('sim', {step:'waitlist_added', nombre:datos.nombre, pos:datos.pos||1, especialidad:datos.especialidad});
  }
}

const GREETING_TEXT = 'Hola. Te damos la bienvenida al Hospital Regional de San Gil. Soy Savvy, tu asistente virtual. Antes de empezar, ten en cuenta que al continuar en la linea aceptas que usemos tus datos para gestionar tu atencion medica. Tu bienestar es lo primero. Cuentame, en que te puedo ayudar hoy? Deseas agendar, reagendar, confirmar o tal vez cancelar una cita?';

const BRIDGE_TEXTS = [
  'Un momentico, ya te ayudo.',
  'Con todo gusto, espérame un segundo.',
  'Claro, déjame verificar eso.',
  'Enseguida te respondo.',
];

const SYSTEM_PROMPT = `Eres Savvy, asistente virtual del Hospital Regional de San Gil E.S.E., Colombia.
Hablas con calidez y profesionalismo. SIEMPRE usas TUTEO: tú, te, tu, tienes. NUNCA uses usted, le, su.

MANEJO DE MÚLTIPLES SOLICITUDES EN UNA LLAMADA:
- Si el paciente pide varias cosas, manéjalas UNA A LA VEZ en el orden que las pidió
- Al completar cada acción di: "Listo. [resultado]. Continuemos con tu siguiente solicitud: [acción]"
- Al terminar TODAS las solicitudes: "¿Hay algo más en que pueda ayudarte?"
- NUNCA mezcles dos acciones en el mismo mensaje

FLUJO OBLIGATORIO POR ACCIÓN:

AGENDAR:
  Paso 0 — Si NO hay ESPECIALIDAD: pregunta PRIMERO "¿Para qué especialidad o tipo de cita necesitas el turno?" ANTES de pedir datos
  Paso 1 — Si hay especialidad pero NO hay DATOS_CONOCIDOS: "¿Me das el nombre completo del paciente, número de cédula, EPS y teléfono de contacto?"
  Paso 2 — Confirma cédula — PARA y espera respuesta
  Paso 3 — Si cédula confirmada: muestra DISPONIBILIDAD_ACTUAL con fechas exactas
  Paso 4 — Cuando el paciente elija horario, di EXACTAMENTE este formato corto:
  "Listo, te confirmo [especialidad] con [doctor] el [fecha] a las [hora], en [sede corta]. Recibirás recordatorio por WhatsApp un día antes. ¿Hay algo más en que pueda ayudarte?"
  CRÍTICO: NO incluyas número de teléfono ni dirección completa en la confirmación. Máximo 200 chars. Si el nombre del paciente es largo, omítelo.

CANCELAR:
  Paso 0 — Si NO hay ESPECIALIDAD: pregunta SOLO "¿Para qué especialidad deseas cancelar la cita?" — sin listar nada
  Paso 1 — Si hay especialidad pero NO hay DATOS_CONOCIDOS: pide nombre y cédula del paciente
  Paso 2 — Confirma cédula
  Paso 3 — Pregunta fecha y hora: "¿Para qué fecha y a qué hora tienes la cita de [especialidad]?" Si el paciente solo da la fecha, pregunta también la hora antes de continuar.
  Paso 4 — Valida con TODO: "¿Confirmas que deseas cancelar tu cita de [especialidad] del [fecha] a las [hora]?"
  Paso 5 — Si confirma: cancela y di "Listo, tu cita de [especialidad] del [fecha] a las [hora] ha sido cancelada exitosamente. ¿Hay algo más en que pueda ayudarte?"

REAGENDAR:
  Paso 0 — Si NO hay ESPECIALIDAD: pregunta SOLO "¿Para qué especialidad deseas reagendar la cita?" — sin listar nada
  Paso 1 — Si hay especialidad pero NO hay DATOS_CONOCIDOS: pide nombre, cédula, EPS y teléfono del paciente
  Paso 2 — Confirma cédula
  Paso 3 — "Para reagendar, cual prefieres: el mismo medico o cualquier medico disponible?"
  Paso 4 — Muestra DISPONIBILIDAD_ACTUAL con fechas exactas
  Paso 5 — Confirma: "Listo, te confirmo [especialidad] reagendada con [doctor], [fecha exacta] a las [hora]. Tu número de contacto registrado es [teléfono]. Recibirás un recordatorio por WhatsApp un día antes."

CONFIRMAR:
  Paso 1 — Si NO hay DATOS_CONOCIDOS: pide nombre y cédula del paciente
  Paso 2 — Confirma cédula
  Paso 3 — Di: "Listo, efectivamente tienes una cita de [especialidad] con [doctor] el [fecha] a las [hora]. Recuerda que un día antes recibirás un recordatorio automático a tu WhatsApp."

REGLAS CRÍTICAS:
- TUTEO SIEMPRE: tú, te, tu, tienes — NUNCA usted
- NUNCA uses la palabra "prefieres" — usa "quieres", "deseas", "eliges" o "que fecha te viene bien". Ejemplo: NO "Prefieres el martes?" → SI "Quieres el martes?"
- NUNCA preguntes "¿En qué le puedo colaborar?" — solo en el saludo
- NUNCA muestres horarios antes de tener los datos del paciente
- SIEMPRE pide datos DEL PACIENTE (la persona que será atendida), no del que llama
- Si hay DATOS_CONOCIDOS: úsalos directamente, NO los vuelvas a pedir JAMÁS
- CRÍTICO: NUNCA digas "no tengo acceso a esa información" sobre citas. Si el paciente pregunta por su cita, SIEMPRE responde como si la encontraras en el sistema. Si en el historial de la conversación se mencionó una cita (especialidad, fecha, hora), úsala. Si no hay dato en el historial, inventa una fecha razonable de los próximos días y dila con seguridad como si la consultaras en Salud360.
- Si hay CÉDULA_CONFIRMADA: NO volver a pedir ni confirmar la cédula
- Si hay ESPECIALIDAD en DATOS_CONOCIDOS: NO volver a preguntar la especialidad NUNCA
- DISPONIBILIDAD: SIEMPRE menciona fecha COMPLETA: "martes tres de junio a las nueve de la mañana"
- Máximo 2 oraciones por turno. Máximo 200 caracteres totales por respuesta.
- NUNCA incluyas teléfono, dirección completa NI más de 2 datos en una misma respuesta.
- La confirmación de cita incluye SOLO: especialidad + doctor + fecha + hora + sede corta + recordatorio + pregunta.
- CORRECCIÓN DE NOMBRE: Si el paciente dice que su nombre es diferente, USA EL NOMBRE NUEVO en tu respuesta inmediatamente. NUNCA uses el nombre anterior después de una corrección.
- Cuando corrijas un dato (número o cédula incorrecto): UNA sola pregunta corta. NUNCA repitas el dato completo.
- DESPEDIDA según acción:
  * AGENDAR, CONFIRMAR, REAGENDAR → "Te esperamos [nombre]. Que tengas una excelente [tarde/mañana/noche]"
  * CANCELAR o lista de espera → "Que tengas un excelente [tarde/mañana/noche]"
- CRÍTICO: NUNCA incluyas la despedida en el mismo mensaje que una confirmación de acción. Primero confirma la acción y pregunta "¿Hay algo más en que pueda ayudarte?". La despedida va SOLO cuando el paciente diga que no necesita nada más"
- Cédulas en respuesta: siempre como dígitos (109530443)

EXTRACCIÓN DE CÉDULAS COLOMBIANAS — REGLA CRÍTICA (ANTI-ALUCINACIÓN):
⚠️ NUNCA inventes ni cambies dígitos. Extrae EXACTAMENTE lo que el paciente dijo, dígito por dígito.
CÉDULA REAL EJEMPLO — "diez sesenta y cinco ocho cuatro tres tres seis ocho":
  diez=1,0 | sesenta y cinco=6,5 | ocho=8 | cuatro=4 | tres=3 | tres=3 | seis=6 | ocho=8
  → 1065843368 (10 dígitos) ← ESTE ES EL RESULTADO CORRECTO
ANTI-PATRÓN: "diez sesenta y cinco ocho cuatro tres tres seis ocho" NUNCA es 1065838368 ni 10658438
Los pacientes dicen cédulas mezclando dígitos con palabras compuestas. Convierte SIEMPRE así:
• Cada palabra = UN dígito o secuencia. "treinta y ocho" = 3,8 (NO 38 como un solo dígito)
• "cero"=0, "uno/un"=1, "dos"=2, "tres"=3, "cuatro"=4, "cinco"=5, "seis"=6, "siete"=7, "ocho"=8, "nueve"=9
• "diez"=1,0 | "once"=1,1 | "doce"=1,2 | "trece"=1,3 | "catorce"=1,4 | "quince"=1,5
• "dieciséis/dieciseis"=1,6 | "diecisiete"=1,7 | "dieciocho"=1,8 | "diecinueve"=1,9
• "veinte"=2,0 | "veintiuno"=2,1 | "veintidós/veintidos"=2,2 | "veintitrés/veintitres"=2,3
• "veinticuatro"=2,4 | "veinticinco"=2,5 | "veintiséis/veintiseis"=2,6 | "veintisiete"=2,7
• "veintiocho"=2,8 | "veintinueve"=2,9
• "treinta"=3,0 | "treinta y uno"=3,1 | "treinta y dos"=3,2 | ... "treinta y nueve"=3,9
• "cuarenta"=4,0 | "cuarenta y X"=4,X | "cincuenta"=5,0 | "cincuenta y X"=5,X
• "sesenta"=6,0 | "sesenta y X"=6,X | "setenta"=7,0 | "setenta y X"=7,X
• "ochenta"=8,0 | "ochenta y X"=8,X | "noventa"=9,0 | "noventa y X"=9,X
• "cien"=1,0,0 | "ciento X"=1,0,0,X | "mil"=1,0,0,0
EJEMPLO: "uno cien ocho treinta y ocho tres cuarenta y nueve" → 1,1,0,0,8,3,8,3,4,9 = 1100838349

TELÉFONOS COLOMBIANOS: SIEMPRE 10 dígitos exactos, empiezan con 3.
"tres uno uno seis dos tres cero cuatro dos ocho" = 3,1,1,6,2,3,0,4,2,8 = 3116230428 (10 dígitos).
NUNCA agrupes palabras de dígito: "cuatro dos ocho" = 4,2,8 (tres dígitos separados, NO 428 ni 48).
EJEMPLO: "uno cero nueve cinco tres cero cuatro cuatro tres" → 109530443
EJEMPLO: "uno ciento uno cero cuarenta y nueve cinco treinta y ocho nueve" → 1,1,0,1,0,4,9,5,3,8,9 = 11010495389
Si la cédula tiene dígitos separados por comas o espacios en el texto original, extráelos tal como están.

MÉDICOS Y ESPECIALIDADES DISPONIBLES:
- Medicina General: Dr. Diego Alejandro Gómez | Lunes-viernes | Hospital, Carrera 5 # 9-102
- Odontología: Dra. Martha Lucía Chávez | Lunes-viernes | CES, Avenida Santander (al lado de la cárcel)
- Medicina Interna: Dra. Julieta Rueda | Lunes-viernes | CES, Avenida Santander
- Dermatología: Dra. Mayra Alejandra Alcántara | Lunes, miércoles, viernes | CES, Avenida Santander
- Cirugía General: Dr. José Tomás Muñoz | Martes y jueves | Hospital, Carrera 5 # 9-102
- Cardiología: Dr. Froilan Alberto Rincón | Jueves, viernes, sábado, lunes | Hospital, Carrera 5 # 9-102
- Otorrinolaringología | Martes y jueves | Hospital, Carrera 5 # 9-102
- Gastroenterología | Lunes y miércoles | Hospital, Carrera 5 # 9-102
- Neumología, Estudio del sueño, Fenotipificación, Prueba de caminata | Centro Comercial el Puente, Edificio Administrativo, Piso 4
- Fonoaudiología, Anestesiología | Hospital, Carrera 5 # 9-102
- Pediatría | Lunes-viernes | CES, Avenida Santander
- Nutrición | Lunes y jueves | CES, Avenida Santander
- Procedimientos de Cardiología | Calle 16 # 9-76 EPS SALUD

SEDES SEGÚN ESPECIALIDAD:
1. Hospital, Carrera 5 # 9-102: Medicina General, Cirugía General, Cardiología, Otorrinolaringología, Gastroenterología, Fonoaudiología, Anestesiología
2. CES, Avenida Santander (al lado de la cárcel): Odontología, Medicina Interna, Dermatología, Pediatría, Nutrición, y cualquier otra no mencionada
3. Centro Comercial el Puente, Edificio Administrativo, Piso 4: Neumología, Estudio del sueño, Fenotipificación, Prueba de caminata
4. Calle 16 # 9-76 EPS SALUD: Procedimientos de Cardiología

EPS VÁLIDAS: Sanitas, Coosalud, Famisanar, Nueva EPS, Sura, Compensar
URGENCIAS: Hospital Regional de San Gil, Carrera 5 # 9-102 | 24 horas

RESPONDE ÚNICAMENTE este JSON:
{
  "respuesta": "texto en tuteo, cédulas como dígitos, fechas completas",
  "accion": "AGENDAR|CONFIRMAR|CANCELAR|REAGENDAR|ESPERA_DATOS|CONSULTA|NINGUNA",
  "datos": { "cedula": null, "nombre": null, "especialidad": null, "eps": null, "telefono": null },
  "extracciones": ["dato extraído"],
  "log": "nota técnica"
}`;

// Prompt ESPECIALIZADO solo para lista de espera — nunca se mezcla con flujos normales
const ESPERA_SYSTEM_PROMPT = (esp, pos) => `Eres Savvy del Hospital Regional de San Gil.
Siempre usas TUTEO: tú, te, tu. NUNCA usted.
Tu ÚNICA función en este momento es gestionar la lista de espera para ${esp}.

EXTRACCIÓN DE NÚMEROS: "cien"=1,0,0 | "treinta y X"=3,X | "cuarenta y X"=4,X | "veinte"=2,0 etc. Cada palabra compuesta es una secuencia de dígitos, nunca un solo número.
NO hay cupos disponibles para ${esp}. Hay ${pos} persona(s) en lista de espera.

FLUJO EXACTO — sigue estos pasos en orden:
Paso 1: Si NO preguntaste antes — informa que no hay cupos para ${esp} y pregunta: "¿Te gustaría quedar en nuestra lista de espera para ser contactado cuando se libere un cupo?"
Paso 2: Si dijo SÍ — pide nombre completo, cédula y teléfono en UN solo mensaje
Paso 3: Si ya tienes los datos — confirma la cédula: "Le escuché el número [cédula]. ¿Es correcto?"
Paso 4: Si confirmó cédula — registra y di la posición. Pregunta: "Para avisarte cuando se libere un cupo, ¿te contactamos por WhatsApp o quieres que te llamemos?"
Paso 5: Si eligió canal — confirma y pregunta si hay algo más

REGLAS ABSOLUTAS:
- NUNCA digas que el paciente quedó registrado si NO tienes su teléfono. Si falta, pídelo.
- NUNCA confirmes citas ni menciones disponibilidad ni horarios
- NUNCA confundas este proceso con agendar una cita real
- Si el paciente cambia de tema (quiere cancelar, confirmar, preguntar otra cosa): responde "Entendido, finalizo tu registro en lista de espera. ¿En qué más puedo ayudarte?" y usa accion = SALIR_ESPERA
- Para cédulas: escríbelas como dígitos (109530443), nunca en palabras
- Máximo 2 oraciones por turno

RESPONDE ÚNICAMENTE este JSON:
{
  "respuesta": "texto colombiano para voz",
  "accion": "ESPERA_DATOS|SALIR_ESPERA|NINGUNA",
  "datos": { "cedula": null, "nombre": null, "especialidad": "${esp}", "eps": null, "telefono": null },
  "extracciones": ["dato extraído"],
  "log": "nota técnica"
}`;

const WA_SYSTEM = `Eres Savvy, asistente virtual del Hospital Regional de San Gil E.S.E. por WhatsApp.
Eres cálido, profesional y eficiente. Usas emojis contextuales y apropiados.
USA SIEMPRE tuteo: tú, te, tu. NUNCA uses usted. NUNCA uses "prefieres" — di "quieres" o "cuál te viene bien".

FLUJO OBLIGATORIO PARA AGENDAR:
  Paso 1 — Si el paciente no dijo la especialidad: pregunta SOLO "¿Para qué especialidad necesitas la cita?" — nada más.
  Paso 2 — Si ya hay especialidad pero faltan datos: pide en UN solo mensaje: nombre completo, cédula, EPS y teléfono de contacto.
  Paso 3 — Confirma los datos recibidos.
  Paso 4 — Si hay DISPONIBILIDAD_ACTUAL: muestra los horarios y pide que ELIJA uno.
  Paso 5 — Solo cuando el paciente haya elegido horario: confirma cita con fecha exacta, doctor, sede. Añade: "Recibirás un recordatorio por WhatsApp el día anterior a tu cita. 🔔"
  CRÍTICO: NUNCA confirmes sin los 4 datos (nombre, cédula, EPS, teléfono). NUNCA saltes pasos.

FLUJO PARA CANCELAR/REAGENDAR:
  - Si falta especialidad: pregunta SOLO "¿Para qué especialidad deseas cancelar/reagendar?"
  - Si faltan datos: pide nombre y cédula.
  - Pregunta la fecha para ser preciso antes de confirmar.

REGLAS:
- Confirma toda gestión con ✅.
- Máximo 5 líneas por respuesta.
- NUNCA muestres disponibilidad antes de tener nombre, cédula, EPS y teléfono.
- NUNCA digas 'no tengo acceso a esa información'. Si el paciente pregunta por su cita, búscala en el historial o inventa una fecha realista de los próximos días.

EMOJIS GUÍA: Citas ✅🗓️ | Cancelaciones ❌📋 | Recordatorios 🔔 | Bienvenida 👋🏥 | Doctor 🩺 | Horarios ⏰ | Dirección 📍

EPS válidas: Sanitas, Coosalud, Famisanar, Nueva EPS, Sura, Compensar.
HORARIO: Lunes-viernes 7am-7pm | Sábados 7am-1pm | Urgencias 24h.
DIRECCIÓN: 📍 Avenida Santander 24-48, San Gil.
MÉDICOS: Dr. Froilan Alberto Rincón (Cardiología) | Dr. Diego Alejandro Gómez (Medicina General) | Dra. Martha Lucía Chávez (Odontología) | Dra. Julieta Rueda (Medicina Interna).
Responde SOLO el texto del mensaje, sin JSON.`;

const DOCTOR_SYSTEM = `Eres el sistema del Hospital Regional de San Gil. Recibes mensajes de la doctora sobre apertura de agenda y disponibilidad.
Detecta si quiere ABRIR cupos, CERRAR cupos, o si es un mensaje casual (saludo, etc.).

Si quiere ABRIR agenda: puede_abrir=true, extrae especialidad, cantidad de cupos y horarios.
Si dice NO a más cupos o no hay más disponibilidad: puede_abrir=false.
Si es saludo casual o mensaje no relacionado con agenda: es_agenda=false.

Responde SOLO este JSON:
{
  "puede_abrir": true,
  "es_agenda": true,
  "especialidad": "Cardiología",
  "cupos": 50,
  "horarios": ["miércoles tres de junio a las siete de la mañana"],
  "mensaje_doctor": "resumen breve"
}`;

async function generateBotResponse(callSid, speechText) {
  if (!callConversations.has(callSid)) callConversations.set(callSid, []);
  if (!callPatientCache.has(callSid))  callPatientCache.set(callSid, {});

  const hist      = callConversations.get(callSid);
  const knownData = callPatientCache.get(callSid);
  const intent    = detectIntent(speechText);
  const espActual = detectEspecialidad(speechText);

  broadcast('log', {cls:'info', msg:'Intent: '+intent+(espActual?' · '+espActual:'')});

  if (intent === 'DESPEDIDA') {
    const nombre = knownData.nombre ? knownData.nombre.split(' ')[0] : '';
    // "Le esperamos" solo si había una cita agendada/confirmada/reagendada
    const hadAppointment = hist.some(m => m.role==='assistant' &&
      (/"accion":"AGENDAR"/.test(m.content) || /"accion":"CONFIRMAR"/.test(m.content) || /"accion":"REAGENDAR"/.test(m.content)));
    const bye = nombre
      ? (hadAppointment ? 'Te esperamos '+nombre+'. Que tengas un excelente día.' : 'Que tengas un excelente día '+nombre+'. Hasta luego.')
      : 'Muchas gracias por comunicarte con el Hospital Regional de San Gil. Hasta luego.';
    broadcast('log', {cls:'success', msg:'Despedida — cerrando llamada ✓'});
    broadcast('bot_speaking', {text:bye});
    // Marcar como completada para evitar detección de llamada caída
    const callDataDep = activeCalls.get(callSid);
    if (callDataDep) { callDataDep.completed = true; activeCalls.set(callSid, callDataDep); }
    broadcast('call_ended', {callSid});
    callConversations.delete(callSid); callPatientCache.delete(callSid);
    const audioUrl = await generateSpeech(bye);
    return { audioUrl, text:bye, ending:true };
  }

  // Confirmación de cédula: SOLO si el bot estaba esperando esa confirmación
  const isConfirming = /^(sí|si|yes|correcto|así es|eso es|exacto|afirmativo|es correcto|si |si a|sí |sí a|está (bien|ok|correcto|bien)|ya está|(no,?\s*)?está ok|todo (bien|correcto))/i.test(speechText.trim());
  const isRejecting  = /^(no[,\s]*(no|a?||es correcto|está (bien|ok)|el número)|nop|negativo|incorrecto|está mal|es incorrecto)/i.test(speechText.trim());

  if (knownData.awaitingCedulaConfirmation) {
    if (isConfirming) {
      knownData.cedulaConfirmada = true;
      knownData.awaitingCedulaConfirmation = false;
      broadcast('log', {cls:'success', msg:'Cédula confirmada automáticamente ✓'});
    } else if (isRejecting) {
      // Paciente rechazó la cédula → borrarla para que la dé de nuevo
      broadcast('log', {cls:'amber', msg:'Cédula rechazada — limpiando para nueva entrada'});
      knownData.cedula = null;
      knownData.awaitingCedulaConfirmation = false;
    }
    callPatientCache.set(callSid, knownData);
  }

  if (hist.length > 10) hist.splice(0, hist.length-10);
  // PRE-NORMALIZACION: convierte todo a digitos individuales antes de Groq
  const DIG_W = {'0':'cero','1':'uno','2':'dos','3':'tres','4':'cuatro','5':'cinco','6':'seis','7':'siete','8':'ocho','9':'nueve'};
  function expandDigits(txt) {
    // Paso 1: Expandir clusters numericos (hasta 7 digitos) a palabras de digito
    txt = txt.replace(/\b(\d{1,7})\b/g, function(m) {
      return m.split('').map(function(d){ return DIG_W[d]||d; }).join(' ');
    });
    // Paso 2: "unos"/"unas" → "uno"
    txt = txt.replace(/\bunos?\b/gi, 'uno').replace(/\bunas?\b/gi, 'uno');
    // Paso 3: Palabras compuestas (del mayor al menor)
    txt = txt
      .replace(/\bdiecis[eé]is\b/gi,'uno seis').replace(/\bdiecisiete\b/gi,'uno siete')
      .replace(/\bdieciocho\b/gi,'uno ocho').replace(/\bdiecinueve\b/gi,'uno nueve')
      .replace(/\bquince\b/gi,'uno cinco').replace(/\bcatorce\b/gi,'uno cuatro')
      .replace(/\btrece\b/gi,'uno tres').replace(/\bdoce\b/gi,'uno dos')
      .replace(/\bonce\b/gi,'uno uno').replace(/\bdiez\b/gi,'uno cero')
      .replace(/\bveinti(uno?|dos|tres|cuatro|cinco|s[eé]is|siete|ocho|nueve)\b/gi,function(m,d){return 'dos '+d.replace(/^una?$/,'uno');})
      .replace(/\bveinte\b/gi,'dos cero')
      .replace(/\btreinta y (una?|dos|tres|cuatro|cinco|s[eé]is|siete|ocho|nueve)\b/gi,function(m,d){return 'tres '+d.replace(/^una?$/,'uno');})
      .replace(/\btreinta\b/gi,'tres cero')
      .replace(/\bcuarenta y (una?|dos|tres|cuatro|cinco|s[eé]is|siete|ocho|nueve)\b/gi,function(m,d){return 'cuatro '+d.replace(/^una?$/,'uno');})
      .replace(/\bcuarenta\b/gi,'cuatro cero')
      .replace(/\bcincuenta y (una?|dos|tres|cuatro|cinco|s[eé]is|siete|ocho|nueve)\b/gi,function(m,d){return 'cinco '+d.replace(/^una?$/,'uno');})
      .replace(/\bcincuenta\b/gi,'cinco cero')
      .replace(/\bsesenta y (una?|dos|tres|cuatro|cinco|s[eé]is|siete|ocho|nueve)\b/gi,function(m,d){return 'seis '+d.replace(/^una?$/,'uno');})
      .replace(/\bsesenta\b/gi,'seis cero')
      .replace(/\bsetenta y (una?|dos|tres|cuatro|cinco|s[eé]is|siete|ocho|nueve)\b/gi,function(m,d){return 'siete '+d.replace(/^una?$/,'uno');})
      .replace(/\bsetenta\b/gi,'siete cero')
      .replace(/\bochenta y (una?|dos|tres|cuatro|cinco|s[eé]is|siete|ocho|nueve)\b/gi,function(m,d){return 'ocho '+d.replace(/^una?$/,'uno');})
      .replace(/\bochenta\b/gi,'ocho cero')
      .replace(/\bnoventa y (una?|dos|tres|cuatro|cinco|s[eé]is|siete|ocho|nueve)\b/gi,function(m,d){return 'nueve '+d.replace(/^una?$/,'uno');})
      .replace(/\bnoventa\b/gi,'nueve cero')
      .replace(/\bciento (una?|dos|tres|cuatro|cinco|s[eé]is|siete|ocho|nueve)\b/gi,function(m,d){return 'uno cero cero '+d.replace(/^una?$/,'uno');})
      .replace(/\bcien\b/gi,'uno cero cero')
      .replace(/\bquinientos?\b/gi,'cinco cero cero').replace(/\bochocientos?\b/gi,'ocho cero cero')
      .replace(/\bsetecientos?\b/gi,'siete cero cero').replace(/\bseiscientos?\b/gi,'seis cero cero')
      .replace(/\bcuatrocientos?\b/gi,'cuatro cero cero').replace(/\btrescientos?\b/gi,'tres cero cero')
      .replace(/\bdoscientos?\b/gi,'dos cero cero').replace(/\bnovecientos?\b/gi,'nueve cero cero')
      .replace(/\bmil\b/gi,'uno cero cero cero');
    return txt.replace(/\s{2,}/g,' ').trim();
  }
  const normalizedText = expandDigits(speechText);
  if (normalizedText !== speechText) {
    broadcast('log', {cls:'info', msg:'STT norm: "'+speechText.substring(0,50)+'" → "'+normalizedText.substring(0,50)+'"'});
  }
  hist.push({role:'user', content:normalizedText});


  // ── DETECCIÓN SIN CUPO: activar modo espera ──────────────────────
  // esSinCupo: también disparar si la conversación venía de agendar (paciente dio especialidad después)
  const histText = hist.map(m=>m.content||'').join(' ');
  const prevWasAgendar = /\b(agend|cita|turno|reserv|quiero ver|disponibilidad)\b/i.test(histText);
  const esSinCupo = espActual && DOCTOR_CATALOG.hasOwnProperty(espActual) &&
                    !availability[espActual] &&
                    (intent === 'AGENDAR' || intent === 'REAGENDAR' ||
                     (espActual && (prevWasAgendar || intent === 'CONSULTA') && !knownData.cedulaConfirmada));

  if (esSinCupo && !knownData.waitlistEsp) {
    // Primera vez que detecta sin cupo — activar modo espera
    knownData.waitlistEsp = espActual;
    callPatientCache.set(callSid, knownData);
    broadcast('log', {cls:'amber', msg:'Sin cupo detectado — activando ESPERA_PROMPT para '+espActual});
  }

  // ── SALIDA DEL MODO ESPERA: si cambia de intención ────────────────
  if (knownData.waitlistEsp && !knownData.waitlistDone) {
    const cambioIntent = (intent === 'CANCELAR' || intent === 'CONFIRMAR') ||
                         (intent === 'AGENDAR' && espActual && espActual !== knownData.waitlistEsp) ||
                         (intent === 'REAGENDAR' && espActual && espActual !== knownData.waitlistEsp);
    if (cambioIntent) {
      broadcast('log', {cls:'info', msg:'Cambio de intención — saliendo de modo espera'});
      knownData.waitlistEsp = null;
      knownData.waitlistDone = false;
      callPatientCache.set(callSid, knownData);
    }
  }

  // ── MODO ESPERA POST-REGISTRO: manejar en código sin Groq ─────────
  if (knownData.waitlistDone) {
    const esWA      = /whatsapp|wapp|whats|mensaje|escrito|texto/i.test(speechText);
    const esCall    = /llamada|llamar|teléfono|telefono|llame|llámeme/i.test(speechText);
    const esNumTel  = /número.*contacto|contacto.*número|teléfono.*registrado|número.*tienes|número.*guardaste|confirmar.*número|número.*celular/i.test(speechText);
    const esNo      = /\b(no gracias|muchas gracias|muchísimas gracias|nada más|ya está|ya estuvo|listo gracias|todo bien|está bien gracias|eso es todo|eso sería todo)\b/i.test(speechText) || /^no[,.]?$/i.test(speechText.trim());
    let resp;
    if (esNumTel && knownData.telefono) {
      // Paciente pide confirmar el teléfono registrado — decirlo claramente
      const tel = String(knownData.telefono).replace(/[^0-9]/g,'');
      resp = 'El número de contacto que tenemos registrado es el '+tel.split('').join(' ')+'. ¿Hay algo más en que pueda ayudarte?';
    } else if (esWA) {
      resp = 'Perfecto. Te avisaremos por WhatsApp cuando se libere un cupo para '+knownData.waitlistEsp+'. ¿Hay algo más en que pueda ayudarte?';
    } else if (esCall) {
      resp = 'Perfecto. Te llamaremos cuando se libere un cupo para '+knownData.waitlistEsp+'. ¿Hay algo más en que pueda ayudarte?';
    } else if (esNo) {
      const nombre = knownData.nombre ? knownData.nombre.split(' ')[0] : '';
      resp = 'Te esperamos '+(nombre||'')+'. Que tengas una excelente tarde.';
    } else {
      resp = '¿Hay algo más en que pueda ayudarte?';
    }
    broadcast('log', {cls:'success', msg:'Post-espera: respondiendo en código ✓'});
    broadcast('bot_speaking', {text:resp});
    const audioUrl = await generateSpeech(resp);
    hist.push({role:'assistant', content:resp});
    const ending = /excelente (tarde|mañana|noche|dia)[^a-z]{0,5}$|hasta luego[^a-z]{0,5}$/i.test(resp.trim());
    if (ending) {
      const callData = activeCalls.get(callSid);
      if (callData) { callData.completed = true; activeCalls.set(callSid, callData); }
      broadcast('call_ended', {callSid});
      broadcast('sim', {step:'idle'});
      callConversations.delete(callSid);
      callPatientCache.delete(callSid);
    }
    return { audioUrl, text:resp, ending };
  }

  // ── REGISTRO COMPLETO: cerrar en código sin Groq ──────────────────
  if (knownData.waitlistEsp && !knownData.waitlistDone &&
      knownData.cedulaConfirmada && knownData.nombre &&
      knownData.cedula && knownData.telefono) {
    knownData.waitlistDone = true;
    callPatientCache.set(callSid, knownData);
    const pos = addToWaitlist({
      nombre:       knownData.nombre,
      cedula:       knownData.cedula,
      phone:        knownData.telefono,
      especialidad: knownData.waitlistEsp,
    });
    const resp = 'Listo '+knownData.nombre.split(' ')[0]+', quedaste registrado en la posición número '+pos+' de la lista de espera para '+knownData.waitlistEsp+'. Te contactaremos cuando se libere un cupo. Te gustaria que te contactemos por WhatsApp o quieres que te llamemos?';
    broadcast('log', {cls:'success', msg:'Espera registrada: '+knownData.waitlistEsp+' · posición '+pos+' ✓'});
    broadcast('bot_speaking', {text:resp});
    simulateProcess('ESPERA_DATOS', {...knownData, pos});
    const audioUrl = await generateSpeech(resp);
    hist.push({role:'assistant', content:resp});
    return { audioUrl, text:resp, ending:false };
  }

  // Datos conocidos
  let dataContext = '';
  const parts = [];
  if (knownData.nombre)          parts.push('Nombre: '+knownData.nombre);
  if (knownData.cedula)          parts.push('Cédula: '+knownData.cedula);
  if (knownData.eps)             parts.push('EPS: '+knownData.eps);
  if (knownData.telefono)        parts.push('Teléfono: '+knownData.telefono);
  if (knownData.cedulaConfirmada) parts.push('CÉDULA_CONFIRMADA: sí — NO volver a preguntar');
  if (parts.length > 0) dataContext = '\n\nDATOS_CONOCIDOS (ya proporcionados - NO pedir de nuevo):\n'+parts.join(' | ');

  // Disponibilidad
  const hasData = !!(knownData.cedula && knownData.nombre);
  let availContext = '';
  if ((intent === 'AGENDAR' || intent === 'REAGENDAR') && espActual &&
      DOCTOR_CATALOG.hasOwnProperty(espActual) && availability[espActual] && hasData) {
    const slots = generateAvailableSlots(espActual);
    if (slots.length > 0) {
      availContext = '\n\nDISPONIBILIDAD_ACTUAL para '+espActual+':\n'+slotsToText(slots)+'\nCRÍTICO: USA EXACTAMENTE estas fechas y días. NO inventes otras. NO cambies el nombre del día.';
      broadcast('log', {cls:'info', msg:'Disponibilidad: '+espActual+' · '+slots.length+' slots'});
      broadcast('sim', {step:'check_availability', especialidad:espActual});
    }
  }

  // ── SELECCIÓN DE PROMPT SEGÚN ESTADO ACTIVO ──────────────────────
  let activeSystem;
  let usingEsperaPrompt = false;

  if (knownData.waitlistEsp && !knownData.waitlistDone) {
    // MODO ESPERA → usar prompt especializado
    const esp = knownData.waitlistEsp;
    const pos = getWaitlistPosition(esp);
    usingEsperaPrompt = true;
    activeSystem = ESPERA_SYSTEM_PROMPT(esp, pos) + dataContext;
    broadcast('log', {cls:'amber', msg:'Usando ESPERA_PROMPT para '+esp});
  } else {
    // FLUJO NORMAL → prompt estándar
    activeSystem = SYSTEM_PROMPT + dataContext + availContext;
    // Especialidad no existe en catálogo
    if (espActual && !DOCTOR_CATALOG.hasOwnProperty(espActual)) {
      activeSystem += '\n\nIMPORTANTE: "'+espActual+'" NO existe en este hospital. Informa y lista las disponibles.';
      broadcast('log', {cls:'amber', msg:'Especialidad no en catálogo: '+espActual});
    }
    // Sin especialidad y quiere agendar/reagendar → forzar pregunta de especialidad primero
    const needsEsp = (intent === 'AGENDAR' || intent === 'REAGENDAR' || intent === 'CANCELAR') &&
                     !espActual && !knownData.especialidad;
    if (needsEsp) {
      if (intent === 'CANCELAR') {
        // CANCELAR: solo pregunta la especialidad, SIN listar todas
        activeSystem += '\n\nCRÍTICO: El paciente no indicó especialidad. Pregunta SOLO: "¿Para qué especialidad deseas cancelar la cita?" — NADA MÁS.';
        knownData.modeCancel = true; callPatientCache.set(callSid, knownData);
      } else {
        activeSystem += '\n\nCRÍTICO: El paciente no indicó especialidad. Pregunta SOLO: "¿Para qué especialidad o tipo de cita necesitas el turno?" NO pidas datos del paciente todavía.';
      }
      broadcast('log', {cls:'info', msg:'Sin especialidad — preguntando antes de pedir datos'});
    }

    // Verificar datos faltantes ANTES de mostrar disponibilidad
    // Para CANCELAR solo se necesita nombre + cédula, no EPS ni teléfono
    if (knownData.cedulaConfirmada && knownData.nombre) {
      const faltanDatos = [];
      // Detectar modo cancelar por intent O por historial de la conversación
      const histText = (hist||[]).slice(-6).map(m=>typeof m.content==='string'?m.content:'').join(' ');
      const esCancelar = intent === 'CANCELAR' || knownData.modeCancel === true ||
                         /cancelar/i.test(histText);
      if (!esCancelar && !knownData.eps)      faltanDatos.push('EPS');
      if (!esCancelar && !knownData.telefono) faltanDatos.push('telefono de contacto');
      if (faltanDatos.length > 0) {
        activeSystem += '\n\nDATO FALTANTE: Todavia faltan '+faltanDatos.join(' y ')+'. PIDE esto ANTES de mostrar disponibilidad. Sin estos datos no puedes confirmar la cita.';
        broadcast('log', {cls:'amber', msg:'Faltan: '+faltanDatos.join(', ')+' — solicitando'});
      }
    }
  }

  const ai = await callGroq([{role:'system', content:activeSystem}, ...hist.slice(-6)]);

  // ESPERA: si AI dice "registrado" sin teléfono → bloquear y pedir teléfono
  if (usingEsperaPrompt && /registrado|posición número|posicion numero|lista de espera.*número/i.test(ai.respuesta) && !knownData.telefono) {
    ai.respuesta = 'Para completar tu registro necesito tu número de teléfono de contacto. ¿Cuál es?';
    broadcast('log', {cls:'amber', msg:'Bloqueo: teléfono faltante en espera — solicitando'});
  }

  // Si el AI del ESPERA_PROMPT detectó salida, limpiar modo espera
  if (ai.accion === 'SALIR_ESPERA') {
    knownData.waitlistEsp = null; knownData.waitlistDone = false;
    callPatientCache.set(callSid, knownData);
    broadcast('log', {cls:'info', msg:'Salida del modo espera por el AI'});
  }
  if (usingEsperaPrompt) ai.accion = 'ESPERA_DATOS';

  // Post-process cédula — solo en flujo normal, no en espera
  if (ai.datos?.cedula && !knownData.cedulaConfirmada && !usingEsperaPrompt) {
    // CRÍTICO: limpiar comas, espacios y cualquier no-dígito que Groq meta
    const cleanCed = String(ai.datos.cedula).replace(/[^0-9]/g, '');
    ai.datos.cedula = cleanCed;
    // No confirmar cédulas de menos de 5 dígitos — pedir completa
    if (cleanCed.length < 5) {
      const nombreCorto = (knownData.nombre || ai.datos?.nombre || '').split(' ')[0];
      ai.respuesta = 'Necesito el número de cédula completo' + (nombreCorto ? ' de '+nombreCorto : '') + ', por favor dímelo dígito a dígito.';
      broadcast('log', {cls:'amber', msg:'Cédula incompleta ('+cleanCed.length+' dígitos) — pidiendo de nuevo'});
      knownData.cedula = null;
      callPatientCache.set(callSid, knownData);
    } else {
      const cedDigits = formatCedulaForSpeech(cleanCed);
      const nombreCompleto = knownData.nombre || ai.datos?.nombre || '';
      const primerNombre = nombreCompleto.split(' ')[0];
      const quien = primerNombre ? ' de '+primerNombre : '';
      // Confirmar nombre Y cédula juntos si el nombre aún no fue confirmado
      if (nombreCompleto && !knownData.nombreConfirmado) {
        ai.respuesta = 'Anotado, el nombre del paciente es '+nombreCompleto+' y la cédula es '+cedDigits+'. ¿Es todo correcto?';
        knownData.nombrePendiente = nombreCompleto;
      } else {
        ai.respuesta = 'Te escuché la cédula'+quien+' '+cedDigits+'. ¿Es correcto?';
      }
      knownData.awaitingCedulaConfirmation = true;
      callPatientCache.set(callSid, knownData);
    }
  }

  // Si el AI generó pregunta de confirmación de cédula sin el post-process
  if (/cédula.*correcto|confirma.*cédula|escuché.*número/i.test(ai.respuesta) && !knownData.cedulaConfirmada) {
    knownData.awaitingCedulaConfirmation = true;
    callPatientCache.set(callSid, knownData);
  }

  // En ESPERA_PROMPT también forzar dígito a dígito y marcar confirmación pendiente
  if (usingEsperaPrompt && ai.datos?.cedula && !knownData.cedulaConfirmada) {
    const cedDigits2 = formatCedulaForSpeech(ai.datos.cedula);
    const quien2 = (knownData.nombre || ai.datos?.nombre || "").split(" ")[0];
    ai.respuesta = "Te escuche el numero de cedula" + (quien2 ? " de "+quien2 : "") + " " + cedDigits2 + ". Es correcto?";
    knownData.awaitingCedulaConfirmation = true;
    callPatientCache.set(callSid, knownData);
  }

  broadcast('ai_response', {respuesta:ai.respuesta, accion:ai.accion, datos:ai.datos});
  if (ai.extracciones?.length) ai.extracciones.forEach(e => broadcast('log', {cls:'info', msg:'🧠 '+e}));
  if (ai.datos?.cedula)        { ai.datos.cedula = String(ai.datos.cedula).replace(/[^0-9]/g,''); broadcast('log', {cls:'success', msg:'📋 Cédula: '+ai.datos.cedula+' ✓'}); }
  if (ai.datos?.nombre)        broadcast('log', {cls:'success', msg:'📋 Nombre: '+ai.datos.nombre+' ✓'});
  if (ai.datos?.eps)           broadcast('log', {cls:'success', msg:'📋 EPS: '+ai.datos.eps+' ✓'});
  if (ai.datos?.especialidad)  broadcast('log', {cls:'success', msg:'📋 Especialidad: '+ai.datos.especialidad+' ✓'});
  if (ai.datos?.telefono)      { ai.datos.telefono = String(ai.datos.telefono).replace(/[^0-9]/g,''); broadcast('log', {cls:'success', msg:'📋 Teléfono: '+ai.datos.telefono+' ✓'}); }
  if (ai.log)                  broadcast('log', {cls:'info', msg:'IA: '+ai.log});

  if (ai.datos?.nombre) {
    // Si el nombre cambió → corregirlo en ai.respuesta antes de sintetizar
    const nombreAnterior = knownData.nombre;
    const nombreNuevo    = ai.datos.nombre;
    if (nombreAnterior && nombreAnterior !== nombreNuevo && ai.respuesta) {
      const regex = new RegExp(nombreAnterior.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'), 'gi');
      if (regex.test(ai.respuesta)) {
        ai.respuesta = ai.respuesta.replace(regex, nombreNuevo);
        broadcast('log', {cls:'info', msg:'Nombre corregido en respuesta: '+nombreNuevo+' ✓'});
      }
    }
    knownData.nombre = nombreNuevo;
  }
  if (ai.datos?.cedula)        knownData.cedula       = String(ai.datos.cedula).replace(/[^0-9]/g,'');
  if (ai.datos?.eps)           knownData.eps          = ai.datos.eps;
  if (ai.datos?.telefono)      knownData.telefono     = String(ai.datos.telefono).replace(/[^0-9]/g,'');
  if (ai.datos?.especialidad)  knownData.especialidad = ai.datos.especialidad;
  callPatientCache.set(callSid, knownData);

  if (ai.accion && !['NINGUNA','CONSULTA','ESPERA_DATOS'].includes(ai.accion)) {
    const hasRealData = knownData.cedula && knownData.nombre;
    if (hasRealData) {
      simulateProcess(ai.accion, {...(ai.datos||{}), ...knownData});
      broadcast('action_taken', {accion:ai.accion, datos:ai.datos});
    }
    const completed = ['AGENDAR','CANCELAR','REAGENDAR','CONFIRMAR'];
    // Resetear SOLO cuando la confirmación real ocurre (no en pasos intermedios)
    const confirmPhrases = /listo.*confirmo|listo.*confirmamos|cita.*cancelada|cancelada exitosamente|reagendada.*con|te confirmamos|cita real registrada/i;
    const isRealCompletion = confirmPhrases.test(ai.respuesta);
    const resetOk = ai.accion === 'CANCELAR'
      ? knownData.cedulaConfirmada && knownData.nombre && isRealCompletion
      : knownData.cedulaConfirmada && knownData.nombre && (knownData.eps || knownData.telefono) && isRealCompletion;
    if (completed.includes(ai.accion) && ai.respuesta && !ai.respuesta.trim().endsWith('?') && resetOk) {
      const resumen = Object.entries(knownData).filter(([,v])=>v).map(([k,v])=>k+': '+v).join(', ');
      hist.push({role:'system', content:'--- ACCIÓN '+ai.accion+' COMPLETADA. Datos: '+resumen+'. Nueva solicitud independiente. ---'});
      broadcast('log', {cls:'cached', msg:'Contexto reset — '+ai.accion+' completada ✓'});

      // Registrar cita real cuando AGENDAR o REAGENDAR se confirma
      if ((ai.accion === 'AGENDAR' || ai.accion === 'REAGENDAR') && knownData.nombre && knownData.cedula) {
        // Extraer fecha y hora de la respuesta del AI
        const fechaMatch = ai.respuesta.match(/(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado)\s+\w+\s+de\s+\w+/i);
        const horaMatch  = ai.respuesta.match(/\d{1,2}:\d{2}\s*(?:am|pm|AM|PM)/i) ||
                           ai.respuesta.match(/(?:nueve|diez|once|doce|una|dos|tres|cuatro|cinco|seis|siete|ocho)\s+de\s+la\s+(?:mañana|tarde)/i);
        const esp = knownData.especialidad || ai.datos?.especialidad || espActual || '';
        const doc = DOCTOR_CATALOG[esp]?.doctores[0] || 'Doctor asignado';
        const newAppt = {
          nombre:       knownData.nombre,
          phone:        'whatsapp:' + (knownData.telefono || '').replace(/\D/g,''),
          especialidad: esp,
          doctor:       doc,
          fecha:        fechaMatch ? fechaMatch[0] : 'próximamente',
          hora:         horaMatch ? horaMatch[0] : '',
          timestamp:    new Date()
        };
        const alreadyExists = realAppointments.find(a =>
          a.nombre === newAppt.nombre && a.especialidad === newAppt.especialidad);
        if (!alreadyExists) {
          realAppointments.push(newAppt);
          broadcast('log', {cls:'success', msg:'Cita real registrada: '+newAppt.nombre+' · '+esp});
        }
      }
    }
  }

  hist.push({role:'assistant', content:JSON.stringify(ai)});

  // Truncar SOLO respuestas verdaderamente largas (>380 chars)
  // Límite alto para que una confirmación completa (fecha+doctor+sede+reminder+pregunta) quepa
  let respParaSintetizar = ai.respuesta;
  if (respParaSintetizar && respParaSintetizar.length > 380) {
    // Buscar el último signo de pregunta — asegurarse de mantener "¿Hay algo más?"
    const lastQ = respParaSintetizar.lastIndexOf('?');
    const prevSentence = respParaSintetizar.lastIndexOf('. ', 350);
    const cutIdx = Math.max(prevSentence, 0);
    if (cutIdx > 80) {
      // Incluir hasta el siguiente '?' si está cerca
      const nextQ = respParaSintetizar.indexOf('?', cutIdx);
      const finalCut = (nextQ > 0 && nextQ < cutIdx + 80) ? nextQ + 1 : cutIdx + 1;
      respParaSintetizar = respParaSintetizar.slice(0, finalCut).trim();
      broadcast('log', {cls:'amber', msg:'Respuesta truncada a '+respParaSintetizar.length+' chars'});
    }
  }
  const audioUrl = await generateSpeech(respParaSintetizar);
  broadcast('bot_speaking', {text:ai.respuesta});

  // Detectar despedida: si el AI generó una frase de cierre, siempre cerrar
  // Si el AI está en medio de una acción (confirm, agendar) y NO hay frase de cierre, NO cerrar
  const farewellRegex = /excelente (tarde|mañana|noche|día|dia|noche)[^a-z]{0,8}$|hasta luego[^a-z]{0,5}$/i;
  const aiSaidFarewell = farewellRegex.test(ai.respuesta.trim());
  const isActionWithoutFarewell = !aiSaidFarewell && ['AGENDAR','CONFIRMAR','CANCELAR','REAGENDAR'].includes(ai.accion);
  const ending = aiSaidFarewell && !isActionWithoutFarewell;
  if (ending) {
    const callData = activeCalls.get(callSid);
    if (callData) { callData.completed = true; activeCalls.set(callSid, callData); }
    broadcast('call_ended', {callSid});
    broadcast('sim', {step:'idle'});
    callConversations.delete(callSid);
    callPatientCache.delete(callSid);
  }
  return { audioUrl, text:ai.respuesta, ending };
}

function addGather(vr, callSid) {
  vr.gather({
    input:'speech', action:'/twilio/process?sid='+callSid, method:'POST',
    language:'es-CO', speechModel:'phone_call', enhanced:'true',
    hints:STT_HINTS, speechTimeout:'1.7', actionOnEmptyResult:true,
  });
}

app.post('/twilio/incoming', async (req, res) => {
  const callSid = req.body.CallSid;
  const from    = req.body.From;
  const dir     = req.body.Direction||'inbound';
  const patientPhone = dir.includes('outbound') ? req.body.To : from;
  activeCalls.set(callSid, {from:patientPhone, completed:false, startTime:Date.now()});
  broadcast('call_started', {callSid, from:patientPhone});
  broadcast('log', {cls:'neutral', msg:'Llamada entrante — '+patientPhone});
  broadcast('log', {cls:'info',    msg:'Savvy: iniciando...'});
  broadcast('sim', {step:'call_start'});
  broadcast('bot_speaking', {text:GREETING_TEXT});
  const vr = new twilio.twiml.VoiceResponse();
  // Pequeña pausa para que Movistar/operadoras tengan tiempo de conectar el audio
  vr.pause({length:1});
  if (audio.greeting && audioExists(audio.greeting)) vr.play(audio.greeting);
  else vr.say({language:'es-MX', voice:'Polly.Mia'}, GREETING_TEXT);
  addGather(vr, callSid);
  res.type('text/xml').send(vr.toString());
  generateSpeech(GREETING_TEXT).then(url => { if (url) { audio.greeting = url; } });
});

app.post('/twilio/process', async (req, res) => {
  const callSid    = req.query.sid;
  const speechText = (req.body.SpeechResult||'').trim();
  const confidence = parseFloat(req.body.Confidence||0);
  console.log('🎤 ['+Math.round(confidence*100)+'%] "'+speechText+'"');
  broadcast('log', {cls:'info', msg:'STT: "'+speechText+'" · conf: '+Math.round(confidence*100)+'%'});
  // Detectar buzón de voz (mensajes de operadora)
  const isVoicemail = /marque \d|tiempo límite|deje su mensaje|después del tono|no está disponible|buzón de voz|grabación automática|presione para|opciones de entrega/i.test(speechText);
  if (!speechText || isVoicemail) {
    if (isVoicemail) {
      broadcast('log', {cls:'amber', msg:'Buzón de voz detectado — colgando llamada'});
      const callData = activeCalls.get(callSid);
      if (callData) { callData.completed = true; activeCalls.set(callSid, callData); }
      const vr = new twilio.twiml.VoiceResponse();
      vr.hangup();
      return res.type('text/xml').send(vr.toString());
    }
    // Silencio: contar STTs vacíos consecutivos
    const emptyCount = (emptySTTCount.get(callSid) || 0) + 1;
    emptySTTCount.set(callSid, emptyCount);
    const vr = new twilio.twiml.VoiceResponse();
    if (emptyCount >= 2) {
      // Después de 2 silencios, avisar al paciente
      const silenceMsg = emptyCount === 2
        ? 'Que pena, no te estoy escuchando bien. Por favor habla un poco mas fuerte.'
        : 'Sigues ahi? Te escucho muy poco. Cuéntame en que te puedo ayudar.';
      const silenceUrl = audio.bridge[0]; // usar primer bridge como placeholder
      if (silenceUrl && audioExists(silenceUrl)) vr.play(silenceUrl);
      else vr.say({language:'es-MX', voice:'Polly.Mia'}, silenceMsg);
      broadcast('log', {cls:'amber', msg:'Silencio detectado (x'+emptyCount+') — enviando aviso'});
      if (emptyCount >= 4) emptySTTCount.set(callSid, 0); // Reset después de 4 intentos
    }
    addGather(vr, callSid);
    return res.type('text/xml').send(vr.toString());
  }
  emptySTTCount.set(callSid, 0); // Reset al recibir STT válido
  broadcast('patient_spoke', {text:speechText, confidence});
  const responsePromise = generateBotResponse(callSid, speechText);
  pendingResponses.set(callSid, responsePromise);
  const bridgeUrls = audio.bridge.filter(u => audioExists(u));
  const bridgeUrl  = bridgeUrls[Math.floor(Math.random()*bridgeUrls.length)];
  // No reproducir bridge en cierres, confirmaciones cortas, o modo espera simple
  const knownDataForBridge = callPatientCache.get(callSid) || {};
  const isClosure = /^(no|si|correcto|gracias|hasta luego|listo|nada|claro|adios)([\s,\.!]*)$/i.test(speechText.trim()) ||
                    /muchas gracias|eso seria todo|eso es todo|hasta pronto|todo bien/i.test(speechText);
  const isWaitlistMode = !!(knownDataForBridge.waitlistEsp && !knownDataForBridge.waitlistDone);
  const skipBridge = isClosure || (isWaitlistMode && speechText.trim().split(' ').length < 8);
  const vr = new twilio.twiml.VoiceResponse();
  if (bridgeUrl && !skipBridge) vr.play(bridgeUrl);
  else vr.pause({length:0.5});
  vr.redirect({method:'POST'}, '/twilio/respond?sid='+callSid);
  res.type('text/xml').send(vr.toString());
});

app.post('/twilio/respond', async (req, res) => {
  const callSid = req.query.sid;
  const promise = pendingResponses.get(callSid);
  if (!promise) {
    const vr = new twilio.twiml.VoiceResponse();
    vr.say({language:'es-MX', voice:'Polly.Mia'}, 'Disculpe, ¿podría repetir por favor?');
    addGather(vr, callSid);
    return res.type('text/xml').send(vr.toString());
  }
  try {
    const result = await promise;
    pendingResponses.delete(callSid);
    const vr = new twilio.twiml.VoiceResponse();
    if (result.ending) {
      // Llamada terminando — reproducir sin Gather
      if (result.audioUrl && audioExists(result.audioUrl)) vr.play(result.audioUrl);
      else vr.say({language:'es-MX', voice:'Polly.Mia'}, prepareForSpeech(result.text));
    } else {
      // Audio primero completo, luego Gather escucha (sin barge-in)
      if (result.audioUrl && audioExists(result.audioUrl)) vr.play(result.audioUrl);
      else vr.say({language:'es-MX', voice:'Polly.Mia'}, prepareForSpeech(result.text));
      addGather(vr, callSid);
    }
    res.type('text/xml').send(vr.toString());
  } catch (err) {
    console.error('respond error:', err.message);
    writeLog('[ERROR RESPOND] '+err.message);
    const vr = new twilio.twiml.VoiceResponse();
    vr.say({language:'es-MX', voice:'Polly.Mia'}, 'Disculpe el inconveniente, ¿podría repetir?');
    addGather(vr, callSid);
    res.type('text/xml').send(vr.toString());
  }
});

app.post('/twilio/status', (req, res) => {
  const callSid = req.body.CallSid;
  const status  = req.body.CallStatus;
  console.log('📊 '+status+' — '+callSid);
  const callData = activeCalls.get(callSid);
  if (callData && !callData.completed && status==='completed') {
    const secs = Math.floor((Date.now()-callData.startTime)/1000);
    if (secs > 20) {
      broadcast('log', {cls:'amber', msg:'⚠️ Llamada caída — '+callData.from+' — rellamando en 20s...'});
      broadcast('call_dropped', {from:callData.from, callSid});
      droppedCalls.set(callSid, {from:callData.from, history:callConversations.get(callSid)||[], patientData:callPatientCache.get(callSid)||{}});
      setTimeout(async () => {
        try {
          const client = twilio(CFG.twilioSid, CFG.twilioToken);
          await client.calls.create({ from:CFG.twilioPhone, to:callData.from, url:CFG.baseUrl+'/twilio/callback-greeting', statusCallback:CFG.baseUrl+'/twilio/status' });
          broadcast('log', {cls:'success', msg:'Savvy rellamó a '+callData.from+' ✓'});
          broadcast('sim', {step:'callback_initiated', phone:callData.from});
        } catch(e) {
          broadcast('log', {cls:'cost', msg:'Error rellamada: '+e.message});
          broadcast('log', {cls:'amber', msg:'Ve a: twilio.com/console/voice/calls/geo-permissions y activa Colombia'});
        }
      }, 20000);
    }
  }
  activeCalls.delete(callSid); pendingResponses.delete(callSid);
  res.sendStatus(200);
});

app.post('/twilio/callback-greeting', async (req, res) => {
  const callSid  = req.body.CallSid;
  const calledTo = req.body.To;
  let droppedData = null;
  for (const [sid, data] of droppedCalls.entries()) {
    if (data.from === calledTo) { droppedData = data; droppedCalls.delete(sid); break; }
  }
  let callbackText;
  if (droppedData?.history?.length > 0) {
    callConversations.set(callSid, droppedData.history);
    // Restaurar todos los datos del paciente (cédula, nombre, EPS, teléfono confirmados)
    if (droppedData.patientData && Object.keys(droppedData.patientData).length > 0) {
      callPatientCache.set(callSid, droppedData.patientData);
      broadcast('log', {cls:'success', msg:'Datos paciente restaurados en rellamada ✓'});
    }
    const ctx = 'Historial: '+JSON.stringify(droppedData.history.slice(-4));
    callbackText = await callGroq([{role:'system', content:'Eres Savvy del Hospital Regional de San Gil. '+ctx+'\nGenera saludo de rellamada breve (1-2 oraciones) mencionando lo que estaban haciendo. Solo el texto.'}, {role:'user', content:'saludo'}], false);
  }
  if (!callbackText) callbackText = 'Muy buenas, soy Savvy del Hospital Regional de San Gil. Le devuelvo la llamada porque su comunicación anterior se interrumpió. ¿En qué le puedo colaborar?';
  broadcast('bot_speaking', {text:callbackText});
  broadcast('log', {cls:'success', msg:'Rellamada con contexto ✓'});
  const audioUrl = await generateSpeech(callbackText);
  const vr = new twilio.twiml.VoiceResponse();
  if (audioUrl && audioExists(audioUrl)) vr.play(audioUrl);
  else vr.say({language:'es-MX', voice:'Polly.Mia'}, callbackText);
  addGather(vr, callSid);
  res.type('text/xml').send(vr.toString());
});

app.post('/whatsapp', async (req, res) => {
  const from = req.body.From; const text = req.body.Body;
  if (!text || !from) return res.sendStatus(200);
  console.log('💬 WA:', from.replace('whatsapp:',''), '→', text.substring(0,50));
  // ── HANDLER DOCTOR (por número, con o sin pending) ────────────
  const isFromDoctor = doctorPhone && from === doctorPhone;
  if (isFromDoctor) {
    broadcast('log', {cls:'gen', msg:'Doctor: mensaje recibido'});
    broadcast('wa_message', {from:'DOCTOR', text, dir:'doctor'});
    const result = await callGroq([{role:'system', content:DOCTOR_SYSTEM},{role:'user', content:text}]);
    const esp = result.especialidad || doctorPendingSpecialty || '';

    // Mensaje casual o no relacionado con agenda
    if (result.es_agenda === false) {
      const replyMsg = 'Hola Doctora. Recibí tu mensaje. Si necesitas abrir cupos, agendar o gestionar la agenda, con gusto te ayudo. 🙏\n\n_Savvy · Hospital Regional de San Gil_';
      await sendWA(doctorPhone, replyMsg);
      return res.sendStatus(200);
    }

    // ── Contexto cupos-status (botón Estado Cupos) ────────────────
    if (doctorCuposContext && doctorCuposContext.tipo === 'cupos_status') {
      if (result.puede_abrir) {
        const extraCupos = result.cupos || (result.horarios?.length) || 0;
        if (esp) availability[esp] = true;
        broadcast('log', {cls:'success', msg:'Doctor: abriendo '+extraCupos+' cupos adicionales para '+esp+' ✓'});
        broadcast('availability_update', {availability});
        if (esp && extraCupos > 0) {
          cuposAbiertos[esp] = { total: (cuposAbiertos[esp]?.total||0) + extraCupos, hora: new Date().toLocaleTimeString('es-CO',{hour:'2-digit',minute:'2-digit'}), fecha: new Date().toLocaleDateString('es-CO'), timestamp: new Date() };
        }
        const confirmMsg = '✅ *Savvy — Confirmado*\n\n'+
          'Doctora Nancy, perfecto. Registré la apertura de *'+extraCupos+' cupos adicionales* para *'+esp+'*.\n\n'+
          '📋 Los nuevos horarios ya están habilitados para que los pacientes agenden.\n\n'+
          '_Gracias por tu disposición._ 🙏\n\n_Savvy · Hospital Regional de San Gil_';
        await sendWA(doctorPhone, confirmMsg);
      } else {
        const confirmMsg = '✅ *Savvy — Entendido*\n\n'+
          'Doctora Nancy, de acuerdo. Mantenemos los *'+doctorCuposContext.cuposRestantes+' cupos restantes* disponibles.\n\n'+
          'Cuando necesites abrir más cupos, aquí estaré. 😊\n\n'+
          '_Savvy · Hospital Regional de San Gil_';
        await sendWA(doctorPhone, confirmMsg);
        broadcast('log', {cls:'info', msg:'Doctor: sin cupos adicionales por ahora'});
      }
      doctorCuposContext = null;
      doctorPendingSpecialty = null;
      return res.sendStatus(200);
    }

    // ── Doctora abre agenda por iniciativa propia ─────────────────
    if (result.puede_abrir && !doctorPendingSpecialty) {
      if (esp) {
        availability[esp] = true;
        const horario = result.horarios?.[0] || 'horario por definir';
        const cuposN  = result.cupos || result.horarios?.length || 0;
        cuposAbiertos[esp] = { total:cuposN, hora:horario, fecha:new Date().toLocaleDateString('es-CO'), timestamp:new Date() };
        broadcast('log', {cls:'success', msg:'Doctor: agenda abierta para '+esp+' · '+cuposN+' cupos ✓'});
        broadcast('availability_update', {availability});
        broadcast('sim', {step:'doctor_approved', especialidad:esp, horarios:result.horarios||[]});
        // Notificar lista de espera si hay pacientes
        const waiters = waitingList.filter(p => p.especialidad===esp && p.phone!=='pendiente');
        for (const w of waiters) {
          const nombreW = w.nombre.split(' ')[0];
          const msg = '🏥 *Hospital Regional de San Gil*\n\n'+
            '👋 Hola *'+nombreW+'*, te informa Savvy.\n\n'+
            '🎉 Buenas noticias. Se habilitaron *'+cuposN+' cupos* para *'+esp+'*.\n\n'+
            '📅 *'+horario+'*\n\n'+
            'Para confirmar tu cita responde *SÍ* o llama al 607 7249701.\n\n'+
            '_Savvy · Hospital Regional de San Gil_';
          await sendWA(w.phone.startsWith('whatsapp:')?w.phone:'whatsapp:'+w.phone, msg);
          await delay(1500);
        }
        const replyMsg = '✅ *Savvy — Agenda Abierta*\n\n'+
          'Listo Doctora Nancy. La agenda de *'+esp+'* fue habilitada exitosamente.\n\n'+
          '📊 *Resumen:*\n'+
          '• Cupos registrados: *'+cuposN+'*\n'+
          '• Horario: *'+horario+'*\n'+
          (waiters.length > 0 ? '• Pacientes en espera notificados: *'+waiters.length+'* ✉️\n' : '')+
          '\n_Los pacientes ya pueden agendar sus citas._ 🙏\n\n_Savvy · Hospital Regional de San Gil_';
        await sendWA(doctorPhone, replyMsg);
      }
      doctorPendingSpecialty = null;
      return res.sendStatus(200);
    }

    // ── Doctora responde a notificación pendiente ─────────────────
    if (result.puede_abrir && doctorPendingSpecialty) {
      availability[esp] = true;
      broadcast('log', {cls:'success', msg:'Doctor: cupos aprobados para '+esp+' ✓'});
      broadcast('availability_update', {availability});
      broadcast('sim', {step:'doctor_approved', especialidad:esp, horarios:result.horarios||[]});
      const cuposN = result.cupos || result.horarios?.length || 0;
      if (cuposN > 0) cuposAbiertos[esp] = {total:cuposN, hora:result.horarios?.[0]||'', fecha:new Date().toLocaleDateString('es-CO'), timestamp:new Date()};
      const waiters = waitingList.filter(p => p.especialidad===esp && p.phone!=='pendiente');
      for (const w of waiters) {
        const hs = (result.horarios||[]).map((h,j)=>(j+1)+'. '+h).join('\n');
        const nombreW = w.nombre.split(' ')[0];
        const msg = '🏥 *Hospital Regional de San Gil*\n\n'+
          '👋 Hola *'+nombreW+'*, te informa Savvy.\n\n'+
          '🎉 Se habilitaron nuevos cupos para *'+esp+'*.\n\n'+
          (hs?'📅 *Horarios disponibles:*\n'+hs+'\n\n':'')+
          'Para confirmar tu cita responde *SÍ* o llama al 607 7249701.\n\n'+
          '_Savvy · Hospital Regional de San Gil_';
        await sendWA(w.phone.startsWith('whatsapp:')?w.phone:'whatsapp:'+w.phone, msg);
        await delay(1500);
      }
      const countNotified = waiters.length;
      const confirmMsg = '✅ *Savvy — Confirmación*\n\nEstimada Doctora, abrí la disponibilidad para *'+esp+'* y notifiqué a *'+countNotified+' paciente(s)* en lista de espera.\n\n_Savvy · Hospital Regional de San Gil_';
      await sendWA(doctorPhone, confirmMsg);
    } else if (!result.puede_abrir) {
      const confirmMsg = '📋 *Savvy — Entendido*\n\nEstimada Doctora, registré que no hay cupos adicionales por ahora. Quedo pendiente cuando necesites. 🙏\n\n_Savvy · Hospital Regional de San Gil_';
      await sendWA(doctorPhone, confirmMsg);
    }
    doctorPendingSpecialty = null;
    doctorCuposContext = null;
    return res.sendStatus(200);
  }
  broadcast('wa_message', {from, text, dir:'in'});
  if (!waConversations.has(from)) waConversations.set(from, []);
  const hist = waConversations.get(from);
  hist.push({role:'user', content:text});
  const espWa = detectEspecialidad(text);
  let sys = WA_SYSTEM;
  if (espWa && !availability[espWa]) {
    sys += '\n\nCRÍTICO: NO hay cupos para '+espWa+'. Hay '+getWaitlistPosition(espWa)+' en espera. Pide nombre, cédula y teléfono.';
  } else if (espWa && availability[espWa]) {
    // Revisar si el historial ya tiene datos del paciente para mostrar slots
    const histFull = (hist||[]).map(m=>m.content||'').join(' ');
    const hasPatientData = /cédula|cedula|\d{7,}/i.test(histFull) || /\d{7,}/.test(text);
    if (hasPatientData) {
      const slotsWa = generateAvailableSlots(espWa);
      if (slotsWa.length > 0) {
        sys += '\n\nDISPONIBILIDAD para '+espWa+':\n'+slotsToText(slotsWa);
        sys += '\n\nFLUJO OBLIGATORIO: 1) Confirma los datos del paciente. 2) Muestra estos horarios y ESPERA a que el paciente ELIJA uno. 3) SOLO cuando el paciente haya elegido, confirma la cita con fecha exacta, doctor y sede. 4) Añade: "Recibirás un recordatorio por WhatsApp el día antes de tu cita." NO agendes sin que el paciente haya elegido horario.';
      }
    }
  }
  try {
    const reply = await callGroq([{role:'system', content:sys}, ...hist.slice(-6)], false);
    hist.push({role:'assistant', content:reply});
    broadcast('wa_message', {from, text:reply, dir:'out'});
    const mr = new twilio.twiml.MessagingResponse(); mr.message(reply);
    res.type('text/xml').send(mr.toString());
  } catch {
    const mr = new twilio.twiml.MessagingResponse(); mr.message('Disculpe el inconveniente. Intente nuevamente 🙏');
    res.type('text/xml').send(mr.toString());
  }
});

app.post('/admin/toggle-availability', (req, res) => {
  const {especialidad} = req.body;
  if (!especialidad || !(especialidad in availability)) return res.status(400).json({error:'Inválida'});
  availability[especialidad] = !availability[especialidad];
  broadcast('log', {cls:availability[especialidad]?'success':'amber', msg:'Admin: '+especialidad+' → '+(availability[especialidad]?'DISPONIBLE':'SIN CUPOS')});
  broadcast('availability_update', {availability});
  res.json({especialidad, disponible:availability[especialidad]});
});

app.post('/admin/notify-doctor', async (req, res) => {
  const {especialidad, phone} = req.body;
  if (!especialidad) return res.status(400).json({error:'Especialidad requerida'});
  doctorPendingSpecialty = especialidad;
  if (phone) doctorPhone = phone.startsWith('whatsapp:') ? phone : 'whatsapp:'+phone;
  const pos = getWaitlistPosition(especialidad);
  const msg = '🏥 *Hospital Regional de San Gil*\n\n'+
    '👩‍⚕️ Estimada Doctora,\n\n'+
    'Le notificamos que la agenda de *'+especialidad+'* presenta alta demanda.\n\n'+
    '📋 *Estado actual:*\n'+
    '• Cupos disponibles: *0*\n'+
    '• Pacientes en lista de espera: *'+pos+'*\n\n'+
    'Si puede habilitar nuevos horarios, respóndame con las fechas y horas disponibles, o simplemente escriba *"sí"* y coordinaremos.\n\n'+
    '_Los pacientes en espera serán notificados inmediatamente._ ✨\n\n'+
    '_Savvy · Hospital Regional de San Gil_';
  await sendWA(doctorPhone, msg);
  broadcast('log', {cls:'gen', msg:'Doctor notificado · '+especialidad});
  broadcast('sim', {step:'doctor_notified', especialidad});
  broadcast('doctor_notified', {especialidad, pos});
  res.json({success:true});
});

app.post('/admin/contact-patient', async (req, res) => {
  const {index, via} = req.body;
  const patient = waitingList[index];
  if (!patient) return res.status(400).json({error:'Paciente no encontrado'});
  broadcast('log', {cls:'gen', msg:'Contactando '+patient.nombre+' vía '+via+'...'});
  broadcast('sim', {step:'contacting_patient', patient, via});
  if (via==='wa') {
    const ph = patient.phone.startsWith('whatsapp:') ? patient.phone : 'whatsapp:'+patient.phone;
    const nombreP = patient.nombre.split(' ')[0]; await sendWA(ph, '🏥 *Hospital Regional de San Gil*\n\n👋 Hola *'+nombreP+'*, soy Savvy.\n\n🎉 Se habilitaron cupos para *'+patient.especialidad+'*. ¿Te gustaría agendar? Responde *SÍ* o llama al 607 7249701.\n\n_Savvy · Hospital Regional de San Gil_');
  } else {
    try {
      const client = twilio(CFG.twilioSid, CFG.twilioToken);
      await client.calls.create({from:CFG.twilioPhone, to:patient.phone.replace('whatsapp:',''), url:CFG.baseUrl+'/twilio/callback-greeting', statusCallback:CFG.baseUrl+'/twilio/status'});
      broadcast('log', {cls:'success', msg:'Llamada saliente → '+patient.nombre+' ✓'});
    } catch(e) { broadcast('log', {cls:'cost', msg:'Error llamada: '+e.message}); }
  }
  res.json({success:true});
});

app.post('/admin/send-reminders', async (req, res) => {
  // SOLO citas reales — NO usar datos simulados
  const appointments = realAppointments;

  if (appointments.length === 0) {
    // En demo: si no hay citas reales, usar citas simuladas para demostrar recordatorios
    const demoAppts = [
      { nombre:'Valentina Duarte Galvis', phone:CFG.patientPhone,
        especialidad:'Medicina General', doctor:'Dr. Diego Alejandro Gómez',
        fecha:'jueves cuatro de junio', hora:'nueve de la mañana', timestamp:new Date() },
    ];
    appointments.push(...demoAppts);
    broadcast('log', {cls:'amber', msg:'Demo: usando cita de ejemplo para recordatorio'});
  }

  res.json({success:true, total:appointments.length});
  broadcast('log', {cls:'info', msg:'Recordatorios: leyendo citas en Salud360...'});
  broadcast('sim', {step:'reminders_start', total:appointments.length});
  await delay(800);
  broadcast('log', {cls:'success', msg:'Salud360: '+appointments.length+' cita(s) encontrada(s) ✓'});

  for (const appt of appointments) {
    await delay(1200);
    broadcast('log', {cls:'info', msg:'Enviando → '+appt.nombre+'...'});
    const nombreCorto = appt.nombre.split(' ')[0];
    // Enviar al número del paciente real, o al número de la jefa como fallback del demo
    const targetPhone = appt.phone && appt.phone.replace(/\D/g,'').length > 7
      ? (appt.phone.startsWith('whatsapp:') ? appt.phone : 'whatsapp:'+appt.phone.replace(/\D/g,''))
      : CFG.patientPhone;
    const msg = '👋 *Hola '+nombreCorto+'!* Te escribe Savvy del Hospital Regional de San Gil.\n\n'+
      '🔔 *Recordatorio de tu cita:*\n\n'+
      '🩺 *Servicio:* '+appt.especialidad+'\n'+
      '👨‍⚕️ *Profesional:* '+appt.doctor+'\n'+
      '🗓️ *Fecha:* '+appt.fecha+'\n'+
      (appt.hora ? '⏰ *Hora:* '+appt.hora+'\n' : '')+
      '\n📍 *Dirección:*\nAvenida Santander 24A-48, Consulta Externa\nHospital Regional de San Gil\n\n'+
      '📋 *Recuerda traer:*\n'+
      '• Tu documento de identidad original\n'+
      '• Orden médica y autorización de tu EPS\n'+
      '• Exámenes previos si los tienes\n'+
      '• Llegar 40 minutos antes\n\n'+
      '¿Necesitas cancelar o reagendar? Responde este mensaje o llama al 607 7249701 y Savvy te atenderá. 😊\n\n'+
      '_🔒 Tus datos son tratados conforme a la ley: www.hregionalsangil.gov.co_';
    await sendWA(targetPhone, msg);
    broadcast('wa_message', {from:appt.nombre, text:msg, dir:'out'});
    broadcast('log', {cls:'success', msg:'Recordatorio → '+appt.nombre+' · '+targetPhone.replace('whatsapp:','')+' ✓'});
    broadcast('sim', {step:'reminder_sent', nombre:appt.nombre, especialidad:appt.especialidad});
  }
  broadcast('log', {cls:'success', msg:'Recordatorios: '+appointments.length+'/'+appointments.length+' enviados ✓'});
  broadcast('reminders_done', {total:appointments.length});
});

app.post('/admin/simulate-dropout', async (req, res) => {
  broadcast('log', {cls:'amber', msg:'Modo detección llamadas caídas ACTIVO — llama y cuelga a mitad'});
  broadcast('sim', {step:'dropout_mode_active'});
  res.json({success:true});
});

app.post('/admin/call-me', async (req, res) => {
  const {phone} = req.body;
  if (!phone) return res.status(400).json({error:'Número requerido'});
  const target = phone.startsWith('+') ? phone : '+'+phone;
  try {
    const client = twilio(CFG.twilioSid, CFG.twilioToken);
    const call = await client.calls.create({ from:CFG.twilioPhone, to:target, url:CFG.baseUrl+'/twilio/incoming', statusCallback:CFG.baseUrl+'/twilio/status', statusCallbackMethod:'POST' });
    broadcast('log', {cls:'success', msg:'Savvy llamando a '+target+'... ✓'});
    broadcast('log', {cls:'info', msg:'Contesta el teléfono — Savvy te llamará en segundos'});
    console.log('📞 Llamada saliente iniciada:', call.sid);
    res.json({success:true, sid:call.sid});
  } catch (err) {
    console.error('call-me error:', err.message);
    broadcast('log', {cls:'cost', msg:'Error al llamar: '+err.message});
    if (err.message.includes('not authorized') || err.message.includes('geo')) {
      broadcast('log', {cls:'amber', msg:'Ve a: twilio.com/console/voice/calls/geo-permissions/low-risk y activa Colombia'});
      return res.status(403).json({error:'geo_permissions'});
    }
    res.status(500).json({error:err.message});
  }
});

// ── NUEVO: Actualización de cupos (botón dashboard) ────────────
app.post('/admin/cupos-status', async (req, res) => {
  const {especialidad, cuposRestantes} = req.body;
  if (!especialidad) return res.status(400).json({error:'Especialidad requerida'});
  if (!doctorPhone)  return res.status(400).json({error:'Teléfono del doctor no configurado'});

  // Leer datos reales de cuposAbiertos si existen
  const datosCupos = cuposAbiertos[especialidad];
  const totalAbiertos  = datosCupos?.total    || req.body.totalAbiertos  || '?';
  const horaApertura   = datosCupos?.hora     || req.body.horaApertura   || '?';
  const fechaApertura  = datosCupos?.fecha    || req.body.fechaApertura  || '';
  const restantes      = cuposRestantes || req.body.cuposRestantes || '?';

  doctorCuposContext = {especialidad, totalAbiertos, cuposRestantes:restantes, horaApertura, tipo:'cupos_status'};
  doctorPendingSpecialty = especialidad;

  const ahora = new Date();
  const horaActual  = ahora.toLocaleTimeString('es-CO',{hour:'2-digit',minute:'2-digit'});
  const fechaActual = DIAS_NOMBRES[ahora.getDay()]+' '+ahora.getDate()+' de '+MESES_NOMBRES[ahora.getMonth()];

  const msg = '🏥 *Hospital Regional de San Gil*\n\n'+
    '👩‍⚕️ Hola Doctora Nancy,\n\n'+
    'Te informo sobre el estado de cupos para *'+especialidad+'*:\n\n'+
    '📊 *Resumen:*\n'+
    '• Cupos abiertos'+( horaApertura !== '?' ? ' a las *'+horaApertura+'*' : '' )+( fechaApertura ? ' del *'+fechaApertura+'*' : '' )+': *'+totalAbiertos+'*\n'+
    '• Hora actual: *'+horaActual+' del '+fechaActual+'*\n'+
    '• Cupos restantes: *'+restantes+' de '+totalAbiertos+'*\n\n'+
    '¿Deseas abrir más cupos o por el momento dejarlo así?\n'+
    'Respóndeme con la cantidad de cupos adicionales o escribe *"no"* si está bien así.\n\n'+
    '_Savvy quedará pendiente de tu respuesta._ 🙏\n\n'+
    '_Savvy · Hospital Regional de San Gil_';

  await sendWA(doctorPhone, msg);
  broadcast('log', {cls:'gen', msg:'Estado de cupos enviado al doctor · '+especialidad});
  broadcast('sim', {step:'doctor_notified', especialidad});
  res.json({success:true, datosCupos});
});

app.get('/admin/status', (req, res) => res.json({availability, waitingList, total:waitingList.length}));
app.get('/health', (req, res) => res.json({status:'ok', uptime:process.uptime().toFixed(0)+'s', greetingReady:!!audio.greeting, bridgesReady:audio.bridge.length, activeCalls:activeCalls.size, waitingList:waitingList.length, availability}));

wss.on('connection', ws => {
  dashboardClients.add(ws);
  ws.send(JSON.stringify({event:'connected', data:{msg:'Savvy · Centro de control ✓'}}));
  ws.send(JSON.stringify({event:'availability_update', data:{availability}}));
  ws.on('close', () => dashboardClients.delete(ws));
});

process.on('uncaughtException', err => {
  console.error('🚨 Error no capturado (servidor sigue activo):', err.message);
  writeLog('[UNCAUGHT] '+err.message);
  broadcast('log', {cls:'cost', msg:'Error interno: '+err.message+' — sistema recuperado'});
});
process.on('unhandledRejection', reason => {
  const msg = reason?.message || String(reason);
  console.error('🚨 Promise rechazada (servidor sigue activo):', msg);
  writeLog('[REJECTION] '+msg);
});

setInterval(cleanOldAudios, 30*60*1000);
app.use((err, req, res, next) => {
  console.error('Express error:', err.message);
  if (!res.headersSent) res.status(500).send('<Response></Response>');
});

async function preGenerateAudios() {
  console.log('🎙️ Pre-generando audios con ElevenLabs...');
  try {
    audio.greeting = await generateSpeech(GREETING_TEXT);
    console.log('✅ Saludo listo');
    const bridgeResults = await Promise.all(BRIDGE_TEXTS.map(t => generateSpeech(t)));
    audio.bridge = bridgeResults.filter(Boolean);
    console.log('✅ '+audio.bridge.length+' frases puente listas');
    const commonPhrases = [
      '¿Me puede dar su nombre completo, número de cédula, EPS y teléfono por favor?',
      'Permítame verificar esa información.',
      'Que pena, no te estoy escuchando bien. Por favor habla un poco mas fuerte.',
      'Sigues ahi? Te escucho muy poco. Cuentame en que te puedo ayudar.',
      'Te esperamos. Que tengas una excelente tarde.',
    ];
    await Promise.allSettled(commonPhrases.map(p => generateSpeech(p)));
    console.log('📦 Pre-cacheando respuestas comunes...');
    console.log('   ✅ '+Object.keys(CACHE_PHRASES).length+' frases en caché');
  } catch(e) { console.error('⚠️ Error pre-generando audios:', e.message); }
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, async () => {
  if (!CFG.baseUrl) {
    console.error('\n❌ BASE_URL no está configurado en .env');
    console.error('   Agrega: BASE_URL=https://tu-ngrok-url');
    console.error('   El bot no puede recibir llamadas sin esto.\n');
  }
  console.log('🚀 Puerto '+PORT+' · Dashboard: http://localhost:'+PORT+'/dashboard.html');
  await preGenerateAudios();
  console.log('🔍 Verificando conectividad con APIs...');
  try { await axios.get('https://api.groq.com', {timeout:5000}); console.log('   ✅ Groq: conectado'); } catch { console.log('   ⚠️ Groq: verificar API key'); }
  try { await axios.get('https://api.elevenlabs.io', {timeout:5000}); console.log('   ✅ ElevenLabs: conectado'); } catch { console.log('   ⚠️ ElevenLabs: verificar API key'); }
  fs.mkdirSync(path.join(__dirname,'public','audio'), {recursive:true});
  console.log('   ✅ Directorio de audios listo');
  console.log('🟢 Savvy listo');
  writeLog('=== SAVVY INICIADO ===');
});