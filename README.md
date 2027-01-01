# Turniqo

PWA para pedir turnos por orden de llegada, con panel administrativo real, filas independientes por barbero, notificaciones 15 minutos antes, avisos del equipo y reportes de ventas.

- **Sitio público:** `https://turniqo.site`
- **Panel:** `https://turniqo.site/acceso`
- **Repositorio:** `https://github.com/pacificcodee-star/barberia-turnos`

## Acceso

El panel usa **usuario y contraseña**, sin selector de rol. El servidor decide el rol y el `barberId` de la sesión.

- Usuario principal del negocio: `root`.
- La contraseña del usuario principal quedó configurada como hash PBKDF2-SHA-256; no se guarda en texto plano.
- El acceso de cada barbero se crea desde su formulario en **Barberos** (usuario y contraseña) y también se guarda hasheado.
- Las sesiones se firman con HMAC-SHA-256 y vencen a las 12 horas.

Para rotar la contraseña de `root`, regenera `salt` + `hash` con PBKDF2-SHA-256 (100000 iteraciones, 32 bytes) en `functions/auth-store.js` y vuelve a desplegar. No subas contraseñas en texto plano al repositorio.

## Qué incluye

### Página pública

- Elección de barbero y servicio desde la configuración guardada en el servidor.
- Duraciones visibles en el paso 2 y usadas al calcular la fila.
- Turno con número, código QR y enlace de consulta.
- Consulta del estado del turno y cancelación/reasignación con el código.
- Numeración independiente por barbero.
- Actualización en vivo de la fila.
- Horario de atención y días cerrados visibles en la portada. No se puede sacar turno si el servicio no alcanza a terminar antes del cierre.
- Aviso push automático 15 minutos antes del turno (en iOS requiere instalar la PWA en pantalla de inicio).

### Panel `/acceso`

- **Dashboard:** tarjetas de ventas de hoy, servicios realizados, clientes en espera y ventas del mes; gráfica de 7 días con puntas redondeadas; estado de las filas; turnos de hoy; últimas ventas y servicios más vendidos. El barbero conserva su atención en vivo.
- **Turnos:** filtros por barbero, estado y búsqueda; contadores de pendientes, llamados, atendiendo, finalizados y cancelados; alta manual de turnos; y tabla con acciones para llamar, atender, terminar, cancelar o marcar que el cliente no asistió. Incluye enlaces directos de WhatsApp del cliente y del barbero. A las 5:00 a. m. se reinicia el día: lo que quedó pendiente pasa a “no asistió” y la numeración vuelve a empezar.
- **Indisponibilidad:** cada barbero (o el negocio) bloquea un día y un rango de horas en que no atenderá; la página pública lo muestra como no disponible y el servidor rechaza turnos en ese rango.
- **Barberos:** tabla de equipo con foto, especialidad, servicios realizados, pendiente en fila, estado y acciones; alta y edición en ventana emergente, activar/inactivar conservando el acceso y gestión del acceso al panel (usuario y contraseña).
- **Servicios:** alta, edición, precio, duración, eliminación y precios especiales por fecha (aumento porcentual aplicado al turno y a la venta).
- **Configuración:** nombre visible, teléfono, dirección, logo subido desde el panel y horario personalizado por día (apertura, cierre o cerrado). Los horarios se interpretan siempre en hora de Colombia (`America/Bogota`), sin importar la hora del dispositivo o del servidor.
- **Reportes:** ventas por periodo y barbero, totales, promedio y exportación CSV.

El acceso de negocio ve todos los módulos. El acceso de barbero ve **Dashboard** y **Reportes**, limitados a su propio `barberId`.

Los cambios de barberos, servicios y configuración se guardan en el servidor y aparecen en la página pública en pocos segundos.

## Estructura

```text
barberia-turnos/
├── index.html              # Página pública
├── turno.html              # Comprobante / consulta de turno
├── admin.html              # Login y panel (/acceso)
├── app.js                  # Lógica de la página pública
├── turno.js                # Lógica del comprobante
├── admin.js                # Sesión, módulos, CRUD, KPIs y reportes
├── styles.css              # Tokens, componentes, panel y gráfica
├── manifest.webmanifest    # PWA pública "Turniqo"
├── panel.webmanifest       # PWA del panel (/acceso)
├── staff-push.js           # Avisos del equipo en navegador y PWA
├── sw.js                   # Service worker con auto-actualización
├── pwa.js                  # Registro de service worker e instalación
├── notify-worker.js        # Tareas de avisos, cierre y mantenimiento
├── server.mjs              # Servidor Node para el VPS (Hostinger)
├── Dockerfile              # Imagen del servidor
├── deploy/hostinger/       # Compose y variables de ejemplo
└── functions/
    ├── auth-token.js       # Firma/verificación HMAC de sesiones
    ├── auth-store.js       # Usuarios, PBKDF2 y hash de root
    ├── config-store.js     # Normalización de configuración
    ├── session.js          # Helper de token
    └── api/
        ├── auth.js         # Login por usuario/contraseña
        ├── config.js       # Configuración pública / escritura de negocio
        ├── users.js        # Altas y bajas de usuarios barbero
        ├── queue.js        # Turnos, duraciones, ventas y sesión
        ├── notify.js       # Suscripciones push de clientes
        └── staff-notify.js # Suscripciones push del equipo
```

## Datos del sistema

En Hostinger se guardan en `/opt/turniqo/data/kv.json`, dentro del volumen del contenedor `turniqo`.

| Clave | Contenido |
| --- | --- |
| `queue_state_v2` | Filas por barbero y ventas (`state.sales`). |
| `admin_config_v1` | Barberos, servicios y datos del negocio. |
| `admin_users_v1` | Usuarios con `salt`, `hash` e iteraciones. |
| `notify_subs_v1` | Suscripciones push de clientes por código de turno. |
| `staff_push_v1` | Suscripciones push de los dispositivos del equipo. |
| `staff_events_v1` | Eventos pendientes de push para el equipo o el cliente. |
| `staff_notices_v1` | Historial de avisos de la campana del equipo. |
| `turn_history_v1` | Historial real de turnos con estados y eventos. |
| `staff_read_state_v1` | Última lectura de avisos por negocio o barbero. |
| `barber_unavailability_v1` | Bloqueos de día y horas por barbero. |
| `whatsapp_pending_<id>` | Mensajes de WhatsApp que no se pudieron enviar (7 días). |
| `whatsapp_log_v1` | Últimos mensajes manuales enviados por barbero. |
| `whatsapp_webhook_v1` | Últimos eventos recibidos del webhook de Evolution. |
| `whatsapp_connection_v1` | Estado de conexión por instancia de WhatsApp. |

## APIs

| Ruta | Uso |
| --- | --- |
| `POST /api/auth` | `username` + `password`; devuelve token, expiración y perfil público. |
| `POST /api/password-reset` | Solicita un enlace o confirma una nueva contraseña; solo cuentas de barberos. |
| `GET /api/config` | Configuración pública. |
| `POST /api/config` | Guarda configuración; solo rol `negocio`. |
| `GET /api/users` | Lista usuarios; solo rol `negocio`. |
| `POST /api/users` | Crea usuario barbero con contraseña hasheada; solo rol `negocio`. |
| `PUT /api/users` | Actualiza usuario o contraseña de un acceso de barbero; solo rol `negocio`. |
| `DELETE /api/users?id=...` | Elimina usuario barbero; solo rol `negocio`. |
| `GET /api/queue` | Estado compartido de las filas. |
| `POST /api/queue` | `join`, `cancel`, `reassign`, `confirm`, `next`, `attend`, `done`, `noshow`, `delete` y `reset`. |
| `POST /api/notify` | Alta/baja de suscripciones push de clientes. |
| `POST /api/staff-notify` | Alta de la suscripción push del equipo (requiere sesión). |
| `DELETE /api/staff-notify` | Baja de la suscripción push del equipo. |
| `GET /api/staff-notifications` | Historial y avisos sin leer de la campana del equipo. |
| `POST /api/staff-notifications` | Marca los avisos como leídos o los limpia. |
| `GET /api/unavailability` | Bloqueos de disponibilidad por barbero. |
| `POST /api/unavailability` | Guarda o elimina un bloqueo (requiere sesión). |
| `GET /api/whatsapp-instance` | Estado de la instancia de WhatsApp de un barbero. |
| `POST /api/whatsapp-instance` | Conecta el QR o configura el webhook de la instancia. |
| `GET/POST /api/whatsapp-send` | Historial y envío de mensajes manuales de WhatsApp. |
| `GET /api/turn-history` | Historial real de turnos (requiere sesión). |
| `POST /api/whatsapp-webhook` | Eventos de Evolution API por instancia. |

El token se envía como `Authorization: Bearer <token>` (o en `token` para las rutas que lo aceptan). Las acciones `next`, `done` y `reset` validan sesión; un barbero solo puede actuar sobre su `barberId`.

## Desarrollo local

```bash
node server.mjs
```

Abre `http://localhost:3000`. El servidor sirve la página, las APIs y los datos guardados en `./data/kv.json`.

## Despliegue en Hostinger

El sitio corre en el VPS de Hostinger en `https://turniqo.site`:

- Aplicación: `/opt/turniqo/app`
- Datos: `/opt/turniqo/data/kv.json`
- Contenedor: `docker compose` en `/opt/turniqo/docker-compose.yml`
- Cada minuto, un cron en el VPS hace `git pull` desde GitHub y reconstruye el contenedor si hay un commit nuevo.

Si cambias `AUTH_SECRET`, las sesiones activas quedan invalidadas.

## WhatsApp

Los mensajes (turno nuevo, cancelado, renovado, llamado, no asistió y agradecimiento) se envían con **Evolution API** o **Meta Cloud API** si están configuradas en el servidor:

- Evolution: `WHATSAPP_API_URL`, `WHATSAPP_API_KEY`.
- Meta Cloud: `WHATSAPP_CLOUD_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`.
- Opcional: `WHATSAPP_DEFAULT_COUNTRY=57`, `WHATSAPP_WEBHOOK_SECRET`.

Cada barbero usa su propia instancia (`barberia_2`, `barberia_3`, etc.) y su webhook `/api/whatsapp-webhook?instance=<instancia>`, así no choca con otras instancias del mismo Evolution API. El módulo **WhatsApp** del panel permite vincular el número por QR, configurar el webhook y enviar mensajes manuales.

Sin canal configurado, el mensaje no se envía y queda guardado como pendiente. El barbero también puede iniciar sesión con el número de WhatsApp de su ficha.

## Notificaciones

El servidor ejecuta cada minuto las tareas de avisos: envía push cuando faltan 15 minutos para el turno del cliente o cuando llega, procesa los avisos del equipo cuando un cliente saca un turno, lo cancela o lo renueva, y cierra automáticamente los servicios terminados. Usa la duración guardada en cada turno y la clave privada VAPID configurada en el servidor.

El panel se puede instalar como PWA desde `/acceso` (`panel.webmanifest`). Los avisos se activan desde la campana del panel o el aviso flotante y funcionan en el navegador y en la app instalada; en iPhone requieren instalar el panel en la pantalla de inicio.

La campana del equipo guarda un historial con los turnos nuevos, cancelados, renovados, llamados, atendidos y los avisos de 15 minutos. Muestra el contador de no leídos, se actualiza en vivo cada 5 segundos y envía push cuando el panel está cerrado. Al llamar a un turno o cancelarlo desde el panel también se avisa al cliente por push.

## Personalización

Barberos, servicios, precios, duraciones y datos del negocio se editan desde el panel; no hace falta modificar código. Colores, tipografía y espaciado están en los tokens de `styles.css`.

### Recuperación de contraseña de barberos

El login incluye **¿Olvidaste tu contraseña?**. El negocio registra el correo de recuperación en la ficha del barbero. El enlace es de un solo uso y vence en 30 minutos; la nueva contraseña debe tener al menos 8 caracteres. La API solo permite cambiar cuentas con rol `barbero`, nunca `root` ni `negocio`.

Para activar el envío, configura en el entorno del contenedor `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` (remitente verificado en Brevo) y `BREVO_SENDER_NAME`. El ejemplo está en `deploy/hostinger/.env.example`. No guardes la API key en GitHub. `APP_URL` debe apuntar al dominio público del sitio para construir el enlace.


## Super Root (primera etapa SaaS)

- **Panel:** `/super-root` (independiente del panel del negocio en `/acceso`).
- **API privada:** `/api/super-root`; exige una sesión firmada con un secreto exclusivo y rol `super_root`.
- **Datos aislados:** `saas_businesses_v1`, `saas_plans_v1` y `saas_modules_v1`. No modifica las claves actuales de turnos, clientes, usuarios ni configuración de la barbería.
- **Funciones de esta etapa:** dashboard, catálogo inicial de planes y módulos, registro de negocios de belleza, búsqueda, filtro, suspensión y reactivación.
- **Límite de alcance:** el registro crea la ficha SaaS del negocio. Todavía no crea credenciales del administrador, espacio de datos separado, sucursales ni conexiones WhatsApp. Esas funciones requieren completar el aislamiento multi-tenant antes de habilitar accesos reales.

### Configurar el acceso Super Root

Define estas variables en el entorno privado del servidor (no las publiques en Git):

- `SUPER_ROOT_USERNAME`: usuario de acceso.
- `SUPER_ROOT_PASSWORD_SALT`: salt aleatorio en hexadecimal (mínimo 16 bytes).
- `SUPER_ROOT_PASSWORD_HASH`: hash PBKDF2-SHA-256 de la contraseña, con 310000 iteraciones y 32 bytes.
- `SUPER_ROOT_SECRET`: secreto aleatorio independiente para firmar sesiones.

Ejemplo para generar salt, hash y secreto en una terminal Bash. La contraseña se solicita sin mostrarla y no se guarda en el repositorio:

```bash
read -r -p "Usuario Super Root: " SUPER_ROOT_USERNAME
read -r -s -p "Contraseña Super Root: " SUPER_ROOT_PASSWORD; echo
SUPER_ROOT_PASSWORD_SALT="$(openssl rand -hex 16)"
SUPER_ROOT_PASSWORD_HASH="$(SUPER_ROOT_PASSWORD="$SUPER_ROOT_PASSWORD" SUPER_ROOT_PASSWORD_SALT="$SUPER_ROOT_PASSWORD_SALT" node --input-type=module -e 'import {pbkdf2Sync} from "node:crypto"; process.stdout.write(pbkdf2Sync(process.env.SUPER_ROOT_PASSWORD, Buffer.from(process.env.SUPER_ROOT_PASSWORD_SALT,"hex"), 310000, 32, "sha256").toString("hex"))')"
SUPER_ROOT_SECRET="$(openssl rand -hex 32)"
unset SUPER_ROOT_PASSWORD
printf '\nSUPER_ROOT_USERNAME=%s\nSUPER_ROOT_PASSWORD_SALT=%s\nSUPER_ROOT_PASSWORD_HASH=%s\nSUPER_ROOT_SECRET=%s\n' "$SUPER_ROOT_USERNAME" "$SUPER_ROOT_PASSWORD_SALT" "$SUPER_ROOT_PASSWORD_HASH" "$SUPER_ROOT_SECRET"
```

Copia los cuatro valores generados al archivo de entorno privado del servicio y reinicia el contenedor. Configura las mismas variables como secretos del entorno si se despliega en Cloudflare Pages. No reutilices `AUTH_SECRET` ni la contraseña del panel del negocio.

**Importante:** esta primera etapa no debe considerarse todavía un SaaS multi-tenant listo para clientes. Antes de crear accesos de negocios, se debe implementar y probar el aislamiento de datos y permisos en todas las APIs, procesos automáticos y conexiones de WhatsApp.
