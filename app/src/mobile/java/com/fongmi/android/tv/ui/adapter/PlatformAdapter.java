package com.fongmi.android.tv.ui.adapter;

import android.view.LayoutInflater;
import android.view.ViewGroup;

import androidx.annotation.NonNull;
import androidx.lifecycle.Lifecycle;
import androidx.lifecycle.LifecycleOwner;
import androidx.lifecycle.ViewTreeLifecycleOwner;
import androidx.recyclerview.widget.RecyclerView;

import com.bumptech.glide.Glide;
import com.fongmi.android.tv.databinding.AdapterMobilePlatformBinding;
import com.fongmi.android.tv.ui.activity.PlatformActivity;
import com.fongmi.android.tv.utils.Backdrop;
import com.fongmi.android.tv.utils.Platform;
import com.fongmi.android.tv.utils.ResUtil;

import java.util.List;

/** 二次开发：手机首页「平台精选」行的平台卡片（奈飞等），点击进入平台页 */
public class PlatformAdapter extends RecyclerView.Adapter<PlatformAdapter.ViewHolder> {

    private final List<Platform> items;
    private final int width;

    public PlatformAdapter(List<Platform> items, boolean tablet) {
        this.items = items;
        this.width = ResUtil.dp2px(tablet ? 320 : 240);
    }

    @Override
    public int getItemCount() {
        return items.size();
    }

    @NonNull
    @Override
    public ViewHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
        AdapterMobilePlatformBinding binding = AdapterMobilePlatformBinding.inflate(LayoutInflater.from(parent.getContext()), parent, false);
        ViewGroup.LayoutParams params = binding.getRoot().getLayoutParams();
        params.width = width;
        params.height = width * 9 / 16;
        return new ViewHolder(binding);
    }

    @Override
    public void onBindViewHolder(@NonNull ViewHolder holder, int position) {
        Platform item = items.get(position);
        holder.item = item;
        holder.binding.wordmark.setText(item.getWordmark());
        holder.binding.wordmark.setTextColor(item.getColor());
        holder.binding.slogan.setText(item.getSlogan());
        holder.binding.getRoot().setOnClickListener(v -> PlatformActivity.start(v.getContext(), item.getKey()));
        if (holder.itemView.isAttachedToWindow()) loadCover(holder);
    }

    @Override
    public void onViewAttachedToWindow(@NonNull ViewHolder holder) {
        loadCover(holder);
    }

    private void loadCover(ViewHolder holder) {
        Platform item = holder.item;
        LifecycleOwner owner = ViewTreeLifecycleOwner.get(holder.itemView);
        if (item == null || owner == null) return;
        item.cover(url -> {
            if (holder.item != item || url.isEmpty() || !holder.itemView.isAttachedToWindow() || owner.getLifecycle().getCurrentState() == Lifecycle.State.DESTROYED) return;
            Glide.with(holder.binding.image).load(Backdrop.sized(url, "w780")).centerCrop().into(holder.binding.image);
        });
    }

    @Override
    public void onViewRecycled(@NonNull ViewHolder holder) {
        holder.item = null;
        Glide.with(holder.binding.image).clear(holder.binding.image);
    }

    static class ViewHolder extends RecyclerView.ViewHolder {

        final AdapterMobilePlatformBinding binding;
        Platform item;

        ViewHolder(AdapterMobilePlatformBinding binding) {
            super(binding.getRoot());
            this.binding = binding;
        }
    }
}
