# Turniqo para Android

Aplicación Android que abre la plataforma web oficial de Turniqo. El login, reservas, panel y datos siguen usando https://turniqo.site y sus APIs actuales.

## Compilar APK de prueba
En GitHub: Actions → Build Turniqo Android APK → Run workflow. Descarga el artefacto `turniqo-debug-apk`. Es un APK de prueba; no se debe distribuir como actualización estable.

## Firma para APK instalables y actualizaciones
Android solo permite actualizar una instalación existente si cada APK está firmado con la misma clave privada. No se debe cambiar ni perder esa clave.

1. Genera una clave de firma privada (JKS) fuera del repositorio.
2. En Settings → Secrets and variables → Actions, agrega:
   - `ANDROID_KEYSTORE_BASE64`: contenido del JKS codificado en Base64.
   - `ANDROID_KEYSTORE_PASSWORD`
   - `ANDROID_KEY_ALIAS`
   - `ANDROID_KEY_PASSWORD`
3. No subas el JKS ni contraseñas al repositorio.
4. Cambia `versionCode` y `versionName` en `app/build.gradle` para cada publicación.
5. Crea y sube una etiqueta Git `v1.0.1`, luego `v1.0.2`, etc. GitHub Actions compila y adjunta el APK a la Release.

La app consulta la última Release de este repositorio y avisa si hay una versión superior. El usuario confirma la descarga y Android solicita autorización/confirmación para instalarla. Android no permite instalar silenciosamente un APK de origen externo en un teléfono normal.

## Navegación
- Inicio: login de la plataforma en `/acceso`.
- Botón inferior: reserva pública en `/`.
- Las pantallas y datos se mantienen en la plataforma web existente.
