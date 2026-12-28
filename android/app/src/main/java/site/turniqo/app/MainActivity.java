package site.turniqo.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.graphics.Color;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;

public class MainActivity extends Activity {
    // La app abre siempre en el mismo login que utiliza el PWA.
    private static final String HOME = "https://turniqo.site/acceso";
    private static final String RELEASES = "https://api.github.com/repos/pacificcodee-star/barberia-turnos/releases/latest";
    private static final String VERSION = "1.1.0";
    private WebView web;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.rgb(31, 90, 67));
        getWindow().setNavigationBarColor(Color.rgb(16, 37, 28));
        getWindow().getDecorView().setSystemUiVisibility(0);

        // No se agrega cabecera ni navegación Android: toda la pantalla la ocupa
        // la web real, con sus propios estilos, menú, botones y comportamiento PWA.
        web = new WebView(this);
        web.setBackgroundColor(Color.WHITE);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setDatabaseEnabled(true);
        web.getSettings().setLoadWithOverviewMode(true);
        web.getSettings().setUseWideViewPort(true);
        web.getSettings().setJavaScriptCanOpenWindowsAutomatically(true);
        web.getSettings().setSupportMultipleWindows(false);
        web.getSettings().setMediaPlaybackRequiresUserGesture(true);

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);

        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String host = uri.getHost() == null ? "" : uri.getHost();
                if ("turniqo.site".equalsIgnoreCase(host) || host.endsWith(".turniqo.site")) {
                    return false;
                }
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
                return true;
            }
        });

        setContentView(web);
        // Siempre iniciar en login al abrir la app, sin restaurar una pantalla anterior.
        web.loadUrl(HOME);
        checkForUpdate();
    }

    private void checkForUpdate() {
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection)new URL(RELEASES).openConnection();
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                c.setRequestProperty("Accept", "application/vnd.github+json");
                if (c.getResponseCode() != 200) return;

                BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream()));
                StringBuilder body = new StringBuilder();
                String line;
                while ((line = r.readLine()) != null) body.append(line);
                JSONObject release = new JSONObject(body.toString());
                String latest = release.optString("tag_name", "").replaceFirst("^v", "");
                JSONArray assets = release.optJSONArray("assets");
                String apk = null;
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject a = assets.getJSONObject(i);
                        if ("turniqo.apk".equals(a.optString("name"))) {
                            apk = a.optString("browser_download_url");
                        }
                    }
                }
                final String url = apk;
                if (isNewer(latest, VERSION) && url != null) {
                    runOnUiThread(() -> showUpdate(latest, url));
                }
            } catch (Exception ignored) {
                // La app sigue funcionando aunque GitHub no esté disponible.
            } finally {
                if (c != null) c.disconnect();
            }
        }).start();
    }

    private boolean isNewer(String remote, String local) {
        try {
            String[] a = remote.split("\\.");
            String[] b = local.split("\\.");
            for (int i = 0; i < Math.max(a.length, b.length); i++) {
                int x = i < a.length ? Integer.parseInt(a[i].replaceAll("[^0-9].*$", "")) : 0;
                int y = i < b.length ? Integer.parseInt(b[i].replaceAll("[^0-9].*$", "")) : 0;
                if (x > y) return true;
                if (x < y) return false;
            }
        } catch (Exception ignored) { }
        return false;
    }

    private void showUpdate(String version, String url) {
        if (isFinishing()) return;
        new AlertDialog.Builder(this)
            .setTitle("Actualización de Turniqo")
            .setMessage("Hay una nueva versión (" + version + "). ¿Deseas descargarla e instalarla?")
            .setNegativeButton("Después", null)
            .setPositiveButton("Actualizar", (d, w) -> downloadUpdate(url))
            .show();
    }

    private void downloadUpdate(String url) {
        try {
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            req.setTitle("Actualización de Turniqo");
            req.setDescription("Descargando la nueva versión");
            req.setMimeType("application/vnd.android.package-archive");
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "turniqo-update.apk");
            DownloadManager dm = (DownloadManager)getSystemService(DOWNLOAD_SERVICE);
            dm.enqueue(req);
            Toast.makeText(this, "Descargando actualización. Ábrela desde las notificaciones al terminar.", Toast.LENGTH_LONG).show();
            if (android.os.Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getPackageName()));
                startActivity(i);
            }
        } catch (Exception e) {
            Toast.makeText(this, "No se pudo iniciar la descarga.", Toast.LENGTH_LONG).show();
        }
    }

    @Override public void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (web != null) web.saveState(out);
    }

    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }
}