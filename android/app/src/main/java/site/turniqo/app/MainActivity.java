package site.turniqo.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.graphics.Color;
import android.view.Gravity;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;

public class MainActivity extends Activity {
    private static final String HOME = "https://turniqo.site/acceso";
    private static final String BOOKING = "https://turniqo.site/";
    private static final String RELEASES = "https://api.github.com/repos/pacificcodee-star/barberia-turnos/releases/latest";
    private static final String VERSION = "1.1.0";
    private WebView web;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.rgb(31,90,67));
        getWindow().setNavigationBarColor(Color.rgb(16,37,28));
        buildScreen();
        if (state == null) web.loadUrl(HOME); else web.restoreState(state);
        checkForUpdate(false);
    }

    private void buildScreen() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(dp(16), dp(7), dp(12), dp(7));
        header.setBackgroundColor(Color.WHITE);
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.turniqo_logo);
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        header.addView(logo, new LinearLayout.LayoutParams(dp(82), dp(42)));
        LinearLayout brand = new LinearLayout(this);
        brand.setOrientation(LinearLayout.VERTICAL);
        brand.setPadding(dp(9), 0, 0, 0);
        TextView title = new TextView(this);
        title.setText("Turniqo");
        title.setTextColor(Color.rgb(31,90,67));
        title.setTextSize(18);
        title.setTypeface(null, 1);
        TextView subtitle = new TextView(this);
        subtitle.setText("URBAN AFRO STYLES BARBERSHOP");
        subtitle.setTextColor(Color.rgb(105,116,109));
        subtitle.setTextSize(9);
        brand.addView(title);
        brand.addView(subtitle);
        header.addView(brand, new LinearLayout.LayoutParams(0, -2, 1));
        Button update = new Button(this);
        update.setText("Actualizar");
        update.setAllCaps(false);
        update.setTextSize(12);
        update.setTextColor(Color.rgb(31,90,67));
        update.setBackgroundTintList(android.content.res.ColorStateList.valueOf(Color.rgb(237,246,242)));
        update.setOnClickListener(v -> checkForUpdate(true));
        header.addView(update, new LinearLayout.LayoutParams(-2, dp(40)));
        root.addView(header);

        View line = new View(this);
        line.setBackgroundColor(Color.rgb(232,237,233));
        root.addView(line, new LinearLayout.LayoutParams(-1, dp(1)));

        web = new WebView(this);
        web.setBackgroundColor(Color.WHITE);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setDatabaseEnabled(true);
        web.getSettings().setLoadWithOverviewMode(true);
        web.getSettings().setUseWideViewPort(true);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String host = uri.getHost() == null ? "" : uri.getHost();
                if ("turniqo.site".equalsIgnoreCase(host) || host.endsWith(".turniqo.site")) return false;
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
                return true;
            }
        });
        root.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));

        LinearLayout nav = new LinearLayout(this);
        nav.setOrientation(LinearLayout.HORIZONTAL);
        nav.setPadding(dp(12), dp(8), dp(12), dp(8));
        nav.setBackgroundColor(Color.WHITE);
        Button login = navButton("Iniciar sesión", true);
        Button book = navButton("Tomar un turno", false);
        nav.addView(login, new LinearLayout.LayoutParams(0, dp(48), 1));
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(0, dp(48), 1);
        bp.leftMargin = dp(8);
        nav.addView(book, bp);
        login.setOnClickListener(v -> web.loadUrl(HOME));
        book.setOnClickListener(v -> web.loadUrl(BOOKING));
        root.addView(nav);
        View bottomLine = new View(this);
        bottomLine.setBackgroundColor(Color.rgb(232,237,233));
        root.addView(bottomLine, new LinearLayout.LayoutParams(-1, dp(1)));
        setContentView(root);
    }

    private Button navButton(String label, boolean primary) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(14);
        b.setTypeface(null, 1);
        b.setTextColor(primary ? Color.WHITE : Color.rgb(31,90,67));
        b.setBackgroundTintList(android.content.res.ColorStateList.valueOf(
            primary ? Color.rgb(31,90,67) : Color.rgb(237,246,242)));
        return b;
    }

    private int dp(int n) { return (int)(n * getResources().getDisplayMetrics().density + 0.5f); }

    private void checkForUpdate(boolean manual) {
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection)new URL(RELEASES).openConnection();
                c.setConnectTimeout(8000); c.setReadTimeout(8000);
                c.setRequestProperty("Accept", "application/vnd.github+json");
                if (c.getResponseCode() != 200) throw new Exception("No se pudo consultar la versión.");
                BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream()));
                StringBuilder body = new StringBuilder(); String line;
                while ((line = r.readLine()) != null) body.append(line);
                JSONObject release = new JSONObject(body.toString());
                String latest = release.optString("tag_name", "").replaceFirst("^v", "");
                JSONArray assets = release.optJSONArray("assets");
                String apk = null;
                if (assets != null) for (int i=0; i<assets.length(); i++) {
                    JSONObject a = assets.getJSONObject(i);
                    if ("turniqo.apk".equals(a.optString("name"))) apk = a.optString("browser_download_url");
                }
                final String url = apk;
                if (isNewer(latest, VERSION) && url != null) runOnUiThread(() -> showUpdate(latest, url));
                else if (manual) runOnUiThread(() -> Toast.makeText(this, "Ya tienes la última versión.", Toast.LENGTH_LONG).show());
            } catch (Exception e) {
                if (manual) runOnUiThread(() -> Toast.makeText(this, "No se pudo comprobar la actualización.", Toast.LENGTH_LONG).show());
            } finally { if (c != null) c.disconnect(); }
        }).start();
    }

    private boolean isNewer(String remote, String local) {
        try {
            String[] a=remote.split("\\."), b=local.split("\\.");
            for (int i=0;i<Math.max(a.length,b.length);i++) {
                int x=i<a.length?Integer.parseInt(a[i].replaceAll("[^0-9].*$","")):0;
                int y=i<b.length?Integer.parseInt(b[i].replaceAll("[^0-9].*$","")):0;
                if(x>y)return true; if(x<y)return false;
            }
        } catch(Exception ignored) {}
        return false;
    }

    private void showUpdate(String version, String url) {
        if (isFinishing()) return;
        new AlertDialog.Builder(this)
            .setTitle("Actualización de Turniqo")
            .setMessage("Hay una nueva versión ("+version+"). ¿Deseas descargarla e instalarla?")
            .setNegativeButton("Después", null)
            .setPositiveButton("Actualizar", (d,w) -> downloadUpdate(url))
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
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:"+getPackageName()));
                startActivity(i);
            }
        } catch(Exception e) {
            Toast.makeText(this, "No se pudo iniciar la descarga.", Toast.LENGTH_LONG).show();
        }
    }

    @Override public void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); if (web != null) web.saveState(out); }
    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}