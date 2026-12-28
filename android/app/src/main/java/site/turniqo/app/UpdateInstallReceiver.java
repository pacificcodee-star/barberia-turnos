package site.turniqo.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.app.DownloadManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.widget.Toast;

public class UpdateInstallReceiver extends BroadcastReceiver {
 @Override public void onReceive(Context context, Intent intent) {
  if (!DownloadManager.ACTION_NOTIFICATION_CLICKED.equals(intent.getAction())) return;
  long id=intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID,-1);
  if(id<0)return;
  DownloadManager dm=(DownloadManager)context.getSystemService(Context.DOWNLOAD_SERVICE);
  Uri apk=dm.getUriForDownloadedFile(id);
  if(apk==null){Toast.makeText(context,"La descarga de Turniqo no se completó.",Toast.LENGTH_LONG).show();return;}
  if(Build.VERSION.SDK_INT>=26 && !context.getPackageManager().canRequestPackageInstalls()){
   Intent settings=new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+context.getPackageName()));
   settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); context.startActivity(settings);
   Toast.makeText(context,"Autoriza instalar aplicaciones para continuar.",Toast.LENGTH_LONG).show(); return;
  }
  Intent install=new Intent(Intent.ACTION_VIEW);
  install.setDataAndType(apk,"application/vnd.android.package-archive");
  install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_ACTIVITY_NEW_TASK);
  context.startActivity(install);
 }
}
