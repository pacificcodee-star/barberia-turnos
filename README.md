# Turniqo (orden de llegada)

Página web simple para que los clientes de Turniqo saquen su turno por **orden de llegada** y vean en tiempo real quién está siendo atendido.

- **Pantalla de clientes:** `index.html` (sacar turno, ver turno actual y fila).
- **Acceso al panel:** `/acceso` (login de negocio o barbero; llamar siguiente, terminar, reiniciar).

## Funciones

- Registro rápido con nombre y servicio (opcional).
- Número de turno automático por orden de llegada.
- Vista en vivo de "Atendiendo ahora" y la fila de espera.
- El cliente ve su posición ("hay X personas delante de ti").
- Login por rol: **negocio** ve todos los barberos; **barbero** queda limitado a su fila.
- Funciona en celular y escritorio (diseño responsive, claro y accesible).
- Backend compartido con **Cloudflare Pages Functions + KV** (para que todos vean la misma fila).

## Estructura

```text
barberia-turnos/
├── index.html          # Página para clientes
├── admin.html          # Panel al que sirve /acceso
├── styles.css          # Estilos
├── app.js              # Lógica de clientes
├── admin.js            # Login y lógica del panel
├── _redirects          # /acceso -> admin.html y cierre de /admin.html
├── functions/
│   ├── auth-token.js   # Firma de sesión del panel
│   └── api/
│       ├── auth.js     # Login por rol
│       ├── queue.js    # API de filas
│       └── notify.js   # Suscripciones push
├── wrangler.toml       # Configuración local/deploy
└── README.md
```

## 1) Probar en tu computadora

Como es una página estática, puedes abrir `index.html` en Brave.  
Para probar con la API local (recomendado), usa Wrangler:

```bash
npm install -g wrangler
wrangler pages dev .
```

> Sin la API, la página usa `localStorage` como modo de prueba local (la fila no se comparte entre dispositivos).

## 2) Subir el código a GitHub (desde Brave)

1. Entra a https://github.com/new (con la cuenta `pacificcodee-star`).
2. Crea un repositorio nuevo (por ejemplo: `barberia-turnos`). Déjalo vacío (sin README).
3. En tu computadora, dentro de la carpeta del proyecto, ejecuta:

```bash
git init
git add .
git commit -m "Turnos de Turniqo por orden de llegada"
git branch -M main
git remote add origin https://github.com/pacificcodee-star/barberia-turnos.git
git push -u origin main
```

Si prefieres hacerlo todo en Brave sin terminal, también puedes crear el repo y subir los archivos con **"uploading an existing file"**.

## 3) Publicar en Cloudflare Pages (desde Brave)

1. Entra a https://dash.cloudflare.com/ y ve a **Workers & Pages**.
2. Clic en **Create** > **Pages** > **Connect to Git**.
3. Autoriza GitHub y selecciona el repo `barberia-turnos`.
4. Configuración de build:
   - **Framework preset:** None
   - **Build command:** *(vacío)*
   - **Build output directory:** `.`
5. Clic en **Save and Deploy**.

Esto publicará la página, pero la fila compartida necesita un KV (paso siguiente).

## 4) Configurar la fila compartida (KV)

Para que todos los clientes vean la misma fila:

1. En Cloudflare Dashboard, ve a **Storage & Databases** > **KV** > **Create**.
2. Nombra el namespace (ej. `barberia-turnos-kv`).
3. Ve a tu proyecto en **Workers & Pages** > tu proyecto > **Settings** > **Bindings**.
4. En **KV namespace bindings**, agrega:
   - **Variable name:** `TURNOS_KV`
   - **KV namespace:** el que creaste
5. Guarda y vuelve a desplegar (Deployments > retry) o haz un nuevo push.

Opcional (recomendado): define los PIN del panel como variables de entorno:
- **Settings** > **Variables and Secrets** > agrega `ADMIN_PIN` (base), o `BUSINESS_PIN` y `BARBER_PIN` para tener credenciales distintas por rol.

## 5) Cambiar el PIN del panel

- En producción (Cloudflare): define `ADMIN_PIN`, o define `BUSINESS_PIN` y `BARBER_PIN` por separado.
- Opcional: define `AUTH_SECRET` para firmar las sesiones con una clave propia.

> El PIN por defecto es `1234`. Cámbialo antes de compartir el enlace.

## 6) Personalizar

- Cambiar el nombre: busca "Turniqo" en `index.html`, `turno.html` y `/acceso` y reemplázalo.
- Colores/tipografía: ajusta los tokens al inicio de `styles.css`.
- Servicios del formulario: edita los botones `data-service`/`data-duration` en `index.html` y los mapas `SERVICE_MINUTES` en `app.js`, `admin.js`, `turno.js`, `functions/api/queue.js` y `notify-worker.js`.

## Nota importante

La página pública es `index.html` (compártela con tus clientes).  
El panel `/acceso` es para el negocio y los barberos; no lo publiques como enlace principal.
