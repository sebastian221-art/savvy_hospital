# 🚀 GUÍA DE DESPLIEGUE — DEMO BOT HOSPITAL SAN GIL
## Para tener listo este fin de semana

---

## PASO 1 — Instalar Node.js (si no lo tienes)
Descarga desde: https://nodejs.org (versión LTS)

---

## PASO 2 — Instalar dependencias
```bash
cd demo-bot
npm install
```

---

## PASO 3 — Configurar variables de entorno
```bash
cp .env.example .env
```
Abre el archivo `.env` y llena cada campo:

### Twilio
- Ve a: https://console.twilio.com
- Copia Account SID y Auth Token
- En "Phone Numbers" compra un número (+1 USA ~$1/mes)
- Pon ese número en TWILIO_PHONE_NUMBER

### ElevenLabs
- Ve a: https://elevenlabs.io → Settings → API Keys
- Copia tu API Key
- Ve a "Voices" → elige la voz → copia el Voice ID

### Groq
- Ve a: https://console.groq.com → API Keys
- Crea una nueva key y cópiala

### WhatsApp Business API
- Ve a: https://developers.facebook.com
- Tu App → WhatsApp → Configuración
- Copia el Token y el Phone Number ID
- Pon cualquier texto en WHATSAPP_VERIFY_TOKEN (ej: "hospital2026")

---

## PASO 4 — Instalar ngrok (para que Twilio llegue a tu PC)
Descarga desde: https://ngrok.com/download
```bash
# Ejecuta ngrok en otra terminal:
ngrok http 3000
```
Copia la URL que te da (ej: https://abc123.ngrok.io)
Pégala en BASE_URL del archivo .env

---

## PASO 5 — Configurar Twilio webhook
1. Ve a: https://console.twilio.com/us1/develop/phone-numbers/manage/incoming
2. Clic en tu número
3. En "A call comes in" → Webhook → pon:
   ```
   https://abc123.ngrok.io/twilio/incoming
   ```
4. Método: HTTP POST
5. Guardar

---

## PASO 6 — Configurar WhatsApp webhook
1. Ve a: https://developers.facebook.com → Tu App → WhatsApp → Configuración
2. En "Webhooks" → Editar
3. URL: `https://abc123.ngrok.io/whatsapp`
4. Token de verificación: el que pusiste en WHATSAPP_VERIFY_TOKEN
5. Suscribirse a: `messages`
6. Verificar y guardar

---

## PASO 7 — Arrancar el servidor
```bash
npm start
```
Verás: `🚀 Servidor activo en puerto 3000`

---

## PASO 8 — Abrir el dashboard
Abre en el navegador:
```
http://localhost:3000/dashboard.html
```
Pon esto en pantalla completa (F11) en el proyector.

---

## PASO 9 — PROBAR
1. Dashboard abierto en pantalla grande ✓
2. Llama al número de Twilio desde cualquier celular
3. El bot contesta con voz ElevenLabs
4. El dashboard muestra todo en tiempo real
5. Escribe al WhatsApp — aparece en el panel derecho

---

## DURANTE EL DEMO
- El bot atiende llamadas reales simultáneamente
- El dashboard se actualiza solo
- Alguien del hospital puede escribir al WhatsApp en vivo
- Todo funciona sin tocar nada

---

## ❓ PROBLEMAS COMUNES

**Bot no contesta:** Verifica que ngrok esté corriendo y el webhook de Twilio apunte a la URL correcta

**Voz no funciona:** Verifica ELEVENLABS_API_KEY y ELEVENLABS_VOICE_ID

**WhatsApp no responde:** Verifica que el webhook esté verificado en Meta Developers

---

## 📞 NÚMERO PARA EL DEMO
El número de Twilio que compraste (+1 USA) es el que cualquier persona del hospital llama para ver el bot en acción.

Muéstralo proyectado en pantalla mientras alguien marca desde su celular.
