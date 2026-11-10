package com.fongmi.android.tv;

import android.view.View;

import androidx.fragment.app.FragmentActivity;

import com.fongmi.android.tv.impl.UpdateListener;
import com.fongmi.android.tv.setting.Setting;
import com.fongmi.android.tv.ui.dialog.UpdateDialog;
import com.fongmi.android.tv.utils.Download;
import com.fongmi.android.tv.utils.FileUtil;
import com.fongmi.android.tv.utils.Github;
import com.fongmi.android.tv.utils.Notify;
import com.fongmi.android.tv.utils.ResUtil;
import com.fongmi.android.tv.utils.Task;
import com.github.catvod.net.OkHttp;
import com.github.catvod.utils.Path;

import org.json.JSONObject;

import java.io.File;

public class Updater implements Download.Callback, UpdateListener {

    private Download download;
    private UpdateDialog dialog;

    private Updater() {
        this.download = Download.create(getApk(null), getFile());
    }

    public static Updater create() {
        return new Updater();
    }

    private File getFile() {
        return Path.cache("update.apk");
    }

    private String getJson() {
        return Github.getJson(BuildConfig.FLAVOR_mode);
    }

    private String getApk(String base) {
        return Github.getApk(base, BuildConfig.FLAVOR_mode + "-" + BuildConfig.FLAVOR_abi);
    }

    // 二次开发：不再用原版的「update」开关（原版点一次取消就永久不提示）。
    // 开机自动检查：跳过用户取消过的那个版本；设置里手动检查：总是提示，并告知结果
    private boolean manual;
    private int code;

    public Updater force() {
        Notify.show(R.string.update_check);
        manual = true;
        return this;
    }

    public void start(FragmentActivity activity) {
        Task.execute(() -> doInBackground(activity));
    }

    private void doInBackground(FragmentActivity activity) {
        try {
            JSONObject object = new JSONObject(OkHttp.string(getJson()));
            String name = object.optString("name");
            String desc = object.optString("desc");
            code = object.optInt("code");
            if (code <= BuildConfig.VERSION_CODE) {
                if (manual) App.post(() -> Notify.show("已是最新版本"));
                return;
            }
            if (!manual && code == Setting.getUpdateSkip()) return;
            // 二次开发：JSON 里可以用 "apk" 字段指定下载目录（后面自动拼「mobile-arm64_v8a.apk」），
            // 或用 "url" 字段给完整下载直链（网盘直链常带参数，原样使用）；换下载服务器不用重新打包
            String url = object.optString("url");
            download = Download.create(url.isEmpty() ? getApk(object.optString("apk")) : url, getFile());
            App.post(() -> show(activity, name, desc));
        } catch (Exception e) {
            e.printStackTrace();
            if (manual) App.post(() -> Notify.show("检查更新失败，请稍后再试"));
        }
    }

    /**
     * 二次开发：检查更新在后台跑，回来时启动它的页面可能已被重建 / 关掉（切深色模式、刷新配置等），
     * 往已销毁的页面上弹窗会崩溃（FragmentManager has been destroyed，5.6.1.5 手机上出现过）。
     * 改为优先用当前在前台的页面；没有能用的页面就不弹，下次启动再提示。
     */
    private void show(FragmentActivity activity, String version, String desc) {
        show(activity, version, desc, 5);
    }

    /** retry：页面正在重建（如手机首页按壁纸换主题会 recreate）时，隔 1 秒再试几次 */
    private void show(FragmentActivity activity, String version, String desc, int retry) {
        FragmentActivity host = usable(App.activity()) ? (FragmentActivity) App.activity() : usable(activity) ? activity : null;
        if (host == null) {
            if (retry > 0) App.post(() -> show(activity, version, desc, retry - 1), 1000);
            return;
        }
        dismiss();
        try {
            dialog = UpdateDialog.create().title(ResUtil.getString(R.string.update_version, version)).desc(desc).listener(this).show(host);
        } catch (Exception e) {
            e.printStackTrace();
            dialog = null;
        }
    }

    private static boolean usable(android.app.Activity activity) {
        if (!(activity instanceof FragmentActivity item)) return false;
        if (item.isFinishing() || item.isDestroyed()) return false;
        return !item.getSupportFragmentManager().isDestroyed() && !item.getSupportFragmentManager().isStateSaved();
    }

    @Override
    public void onConfirm(View view) {
        view.setEnabled(false);
        download.start(this);
    }

    @Override
    public void onCancel(View view) {
        Setting.putUpdateSkip(code);
        download.cancel();
        dismiss();
    }

    private void dismiss() {
        try {
            if (dialog != null) dialog.dismiss();
        } catch (Exception ignored) {
        }
    }

    @Override
    public void progress(int progress) {
        if (dialog != null) dialog.setProgress(progress);
    }

    @Override
    public void error(String msg) {
        Notify.show(msg);
        dismiss();
    }

    @Override
    public void success(File file) {
        FileUtil.openFile(file);
        dismiss();
    }
}
