# Turnos Urban Afro Styles Barbershop (orden de llegada)

Página web simple para que los clientes de Urban Afro Styles Barbershop saquen su turno por **orden de llegada** y vean en tiempo real quién está siendo atendido.

- **Pantalla de clientes:** `index.html` (sacar turno, ver turno actual y fila).
- **Panel del barbero:** `admin.html` (llamar siguiente, terminar, reiniciar).

## Funciones

- Registro rápido con nombre y servicio (opcional).
- Número de turno automático por orden de llegada.
- Vista en vivo de "Atendiendo ahora" y la fila de espera.
- El cliente ve su posición ("hay X personas delante de ti").
- Panel interno para el barbero con PIN.
- Funciona en celular y escritorio (diseño responsive, claro y accesible).
- Backend compartido con **Cloudflare Pages Functions + KV** (para que todos vean la misma fila).

## Estructura

```text
barberia-turnos/
├── index.html          # Página para clientes
├── admin.html          # Panel del barbero
├── styles.css          # Estilos
├── app.js              # Lógica de clientes
├── admin.js            # Lógica del panel
├── functions/
│   └── api/
│       └── queue.js    # API (Cloudflare Pages Function)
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
git commit -m "Turnos de Urban Afro Styles Barbershop por orden de llegada"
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

Opcional (recomendado): define el PIN del barbero como variable de entorno:
- **Settings** > **Variables and Secrets** > agrega `ADMIN_PIN` con tu PIN.

## 5) Cambiar el PIN del barbero

- En el código (modo local/demo): edita `ADMIN_PIN` al inicio de `admin.js`.
- En producción (Cloudflare): define la variable de entorno `ADMIN_PIN` en el proyecto (Settings > Variables and Secrets). El backend la usa automáticamente.

> El PIN por defecto es `1234`. Cámbialo antes de compartir el enlace.

## 6) Personalizar

- Cambiar el nombre: busca "Urban Afro Styles Barbershop" en `index.html`, `turno.html` y `admin.html` y reemplázalo.
- Colores/tipografía: ajusta los tokens al inicio de `styles.css`.
- Servicios del formulario: edita las opciones `<option>` en `index.html` y la lista permitida en `functions/api/queue.js`.

## Nota importante

La página pública es `index.html` (compártela con tus clientes).  
El panel `admin.html` es para el barbero; no lo publiques como enlace principal.
