package com.fongmi.android.tv.ui.presenter;

import android.view.LayoutInflater;
import android.view.ViewGroup;

import androidx.annotation.NonNull;
import androidx.leanback.widget.Presenter;

import com.bumptech.glide.Glide;
import com.fongmi.android.tv.databinding.AdapterHomePlatformBinding;
import com.fongmi.android.tv.utils.Backdrop;
import com.fongmi.android.tv.utils.Platform;

/**
 * 二次开发：首页「平台精选」行的平台卡片（奈飞等）。
 * 背景是该平台当前最热剧集的剧照（TMDB），左侧平台字标；点击进入该平台的片库页。
 */
public class HomePlatformPresenter extends Presenter {

    private final Listener listener;

    public HomePlatformPresenter(Listener listener) {
        this.listener = listener;
    }

    public interface Listener {

        void onPlatformClick(Platform item);

        void onPlatformFocus(Platform item);
    }

    @NonNull
    @Override
    public Presenter.ViewHolder onCreateViewHolder(@NonNull ViewGroup parent) {
        return new ViewHolder(AdapterHomePlatformBinding.inflate(LayoutInflater.from(parent.getContext()), parent, false));
    }

    @Override
    public void onBindViewHolder(@NonNull Presenter.ViewHolder viewHolder, Object object) {
        Platform item = (Platform) object;
        ViewHolder holder = (ViewHolder) viewHolder;
        holder.item = item;
        holder.binding.wordmark.setText(item.getWordmark());
        holder.binding.wordmark.setTextColor(item.getColor());
        holder.binding.slogan.setText(item.getSlogan());
        item.cover(url -> {
            if (holder.item != item || url.isEmpty()) return;
            Glide.with(holder.binding.image).load(Backdrop.sized(url, "w780")).centerCrop().into(holder.binding.image);
        });
        holder.view.setOnClickListener(view -> listener.onPlatformClick(item));
        holder.view.setOnFocusChangeListener((view, hasFocus) -> {
            if (hasFocus) listener.onPlatformFocus(item);
        });
    }

    @Override
    public void onUnbindViewHolder(@NonNull Presenter.ViewHolder viewHolder) {
        ViewHolder holder = (ViewHolder) viewHolder;
        holder.item = null;
        holder.view.setOnFocusChangeListener(null);
        Glide.with(holder.binding.image).clear(holder.binding.image);
    }

    public static class ViewHolder extends Presenter.ViewHolder {

        private final AdapterHomePlatformBinding binding;
        private Platform item;

        public ViewHolder(@NonNull AdapterHomePlatformBinding binding) {
            super(binding.getRoot());
            this.binding = binding;
        }
    }
}
