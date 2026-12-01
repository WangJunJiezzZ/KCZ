package com.fongmi.android.tv.ui.activity;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;

import androidx.leanback.widget.ArrayObjectAdapter;
import androidx.leanback.widget.ItemBridgeAdapter;
import androidx.viewbinding.ViewBinding;

import com.fongmi.android.tv.Product;
import com.fongmi.android.tv.bean.History;
import com.fongmi.android.tv.databinding.ActivityRecentBinding;
import com.fongmi.android.tv.event.RefreshEvent;
import com.fongmi.android.tv.ui.adapter.BaseDiffCallback;
import com.fongmi.android.tv.ui.base.BaseActivity;
import com.fongmi.android.tv.ui.presenter.HistoryPresenter;
import com.fongmi.android.tv.utils.ResUtil;

public final class RecentActivity extends BaseActivity implements HistoryPresenter.OnClickListener {

    private ActivityRecentBinding binding;
    private ArrayObjectAdapter adapter;
    private HistoryPresenter presenter;

    public static void start(Activity activity) {
        activity.startActivity(new Intent(activity, RecentActivity.class));
    }

    @Override
    protected ViewBinding getBinding() {
        return binding = ActivityRecentBinding.inflate(getLayoutInflater());
    }

    @Override
    protected void initView(Bundle savedInstanceState) {
        binding.recycler.setNumColumns(Product.getColumn());
        binding.recycler.setHorizontalSpacing(ResUtil.dp2px(16));
        binding.recycler.setVerticalSpacing(ResUtil.dp2px(16));
        binding.recycler.setItemAnimator(null);
        adapter = new ArrayObjectAdapter(presenter = new HistoryPresenter(this));
        binding.recycler.setAdapter(new ItemBridgeAdapter(adapter));
    }

    @Override
    protected void onResume() {
        super.onResume();
        adapter.setItems(History.get(), new BaseDiffCallback<History>());
        updateEmptyState();
    }

    @Override
    public void onItemClick(History item) {
        VideoActivity.start(this, item.getSiteKey(), item.getVodId(), item.getVodName(), item.getVodPic());
    }

    @Override
    public void onItemDelete(History item) {
        adapter.remove(item.delete());
        RefreshEvent.history();
        updateEmptyState();
    }

    @Override
    public boolean onLongClick() {
        setDeleteMode(true);
        return true;
    }

    @Override
    protected void onBackInvoked() {
        if (presenter.isDelete()) setDeleteMode(false);
        else super.onBackInvoked();
    }

    private void setDeleteMode(boolean enabled) {
        presenter.setDelete(enabled);
        adapter.notifyArrayItemRangeChanged(0, adapter.size());
    }

    private void updateEmptyState() {
        boolean empty = adapter.size() == 0;
        if (empty) presenter.setDelete(false);
        binding.empty.setVisibility(empty ? View.VISIBLE : View.GONE);
    }
}
