package com.fongmi.android.tv.ui.custom;

import android.content.Intent;
import android.graphics.Color;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.VideoView;

import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.fragment.app.FragmentActivity;
import androidx.lifecycle.DefaultLifecycleObserver;
import androidx.lifecycle.Lifecycle;
import androidx.lifecycle.LifecycleOwner;

import com.fongmi.android.tv.R;

public final class StartupVideo implements DefaultLifecycleObserver {

    private static final int TIMEOUT_MS = 7000;
    public static final String PENDING = StartupVideo.class.getName() + ".pending";

    private final FragmentActivity activity;
    private final ViewGroup home;
    private final Runnable onFinished;
    private final Runnable timeout = this::finish;
    private final OnBackPressedCallback back = new OnBackPressedCallback(true) {
        @Override
        public void handleOnBackPressed() {
            finish();
        }
    };

    private FrameLayout overlay;
    private VideoView video;
    private View previousFocus;
    private int previousFocusability;
    private int previousAccessibility;
    private boolean started;

    public static void play(FragmentActivity activity, ViewGroup home, Bundle savedInstanceState, Runnable onFinished) {
        boolean pending = savedInstanceState == null || savedInstanceState.getBoolean(PENDING);
        if (pending && Intent.ACTION_MAIN.equals(activity.getIntent().getAction())) {
            activity.getLifecycle().addObserver(new StartupVideo(activity, home, onFinished));
        } else {
            onFinished.run();
        }
    }

    private StartupVideo(FragmentActivity activity, ViewGroup home, Runnable onFinished) {
        this.activity = activity;
        this.home = home;
        this.onFinished = onFinished;
    }

    @Override
    public void onResume(@NonNull LifecycleOwner owner) {
        if (started) finish();
        else show();
    }

    @Override
    public void onPause(@NonNull LifecycleOwner owner) {
        dismiss();
    }

    private void show() {
        started = true;
        FrameLayout content = activity.findViewById(android.R.id.content);
        previousFocus = activity.getCurrentFocus();
        previousFocusability = home.getDescendantFocusability();
        previousAccessibility = home.getImportantForAccessibility();
        home.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
        home.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);

        overlay = new FrameLayout(activity);
        overlay.setBackgroundColor(Color.BLACK);
        overlay.setElevation(32f);
        overlay.setFocusableInTouchMode(true);
        overlay.setOnClickListener(view -> finish());
        overlay.setContentDescription(activity.getString(R.string.skip_startup_video));
        overlay.setOnKeyListener((view, key, event) -> {
            if ((key == KeyEvent.KEYCODE_DPAD_CENTER || key == KeyEvent.KEYCODE_ENTER) && event.getAction() == KeyEvent.ACTION_UP) finish();
            return key == KeyEvent.KEYCODE_DPAD_CENTER || key == KeyEvent.KEYCODE_ENTER;
        });

        video = new VideoView(activity);
        video.setFocusable(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) video.setAudioFocusRequest(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT);
        overlay.addView(video, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER));
        content.addView(overlay, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        overlay.requestFocus();
        activity.getOnBackPressedDispatcher().addCallback(back);
        overlay.postDelayed(timeout, TIMEOUT_MS);

        video.setOnCompletionListener(player -> finish());
        video.setOnErrorListener((player, what, extra) -> {
            finish();
            return true;
        });
        video.setVideoURI(Uri.parse("android.resource://" + activity.getPackageName() + "/" + R.raw.startup_video));
        video.start();
    }

    private void finish() {
        dismiss();
        if (!activity.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)) return;
        activity.getLifecycle().removeObserver(this);
        onFinished.run();
    }

    private void dismiss() {
        if (overlay == null) return;
        overlay.removeCallbacks(timeout);
        back.remove();
        video.stopPlayback();
        ((ViewGroup) overlay.getParent()).removeView(overlay);
        home.setDescendantFocusability(previousFocusability);
        home.setImportantForAccessibility(previousAccessibility);
        if (previousFocus != null) previousFocus.requestFocus();
        if (activity.getCurrentFocus() == null) home.requestFocus();
        overlay = null;
        video = null;
    }
}
