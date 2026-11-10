package com.fongmi.android.tv.ui.adapter;

import android.view.LayoutInflater;
import android.view.ViewGroup;

import androidx.annotation.NonNull;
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
        item.cover(url -> {
            if (holder.item != item || url.isEmpty()) return;
            Glide.with(holder.binding.image).load(Backdrop.sized(url, "w780")).centerCrop().into(holder.binding.image);
        });
        holder.binding.getRoot().setOnClickListener(v -> PlatformActivity.start(v.getContext(), item.getKey()));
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
