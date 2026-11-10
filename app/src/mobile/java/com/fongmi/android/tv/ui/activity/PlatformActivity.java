package com.fongmi.android.tv.ui.activity;

import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;

import androidx.annotation.Nullable;
import androidx.appcompat.widget.Toolbar;
import androidx.recyclerview.widget.GridLayoutManager;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.viewbinding.ViewBinding;

import com.fongmi.android.tv.App;
import com.fongmi.android.tv.Product;
import com.fongmi.android.tv.bean.Class;
import com.fongmi.android.tv.bean.Result;
import com.fongmi.android.tv.bean.Style;
import com.fongmi.android.tv.bean.Vod;
import com.fongmi.android.tv.databinding.ActivityPlatformBinding;
import com.fongmi.android.tv.model.MobileHomeViewModel.Row;
import com.fongmi.android.tv.ui.adapter.MobileHomeAdapter;
import com.fongmi.android.tv.ui.adapter.TypeAdapter;
import com.fongmi.android.tv.ui.adapter.VodAdapter;
import com.fongmi.android.tv.ui.base.BaseActivity;
import com.fongmi.android.tv.ui.custom.CustomScroller;
import com.fongmi.android.tv.utils.LibraryPlanner;
import com.fongmi.android.tv.utils.Platform;
import com.fongmi.android.tv.utils.ResUtil;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 二次开发：手机平台页（奈飞等），对应电视版的平台片库页。
 * - 行模式：顶部分类（剧集 / 电影 / 动画 …），每个分类按筛选拆成多行（规则同电视片库 LibraryPlanner），切回分类不重新请求
 * - 网格模式：行的「查看全部」再开一个本页面，带该行的筛选条件，滚到底翻页
 * 片单来自 TMDB（见 Platform）；点片子直接进播放页按片名全站找片，播放页底部可换其他站点。
 */
public class PlatformActivity extends BaseActivity implements VodAdapter.OnClickListener, TypeAdapter.OnClickListener, CustomScroller.Callback {

    /** 去重后少于这么多部就不成行 */
    private static final int MIN_ROW_ITEMS = 4;
    private static final int ROW_ITEMS = 20;
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    private ActivityPlatformBinding mBinding;
    private Platform mPlatform;
    private Result mHome;
    private TypeAdapter mTypeAdapter;
    private MobileHomeAdapter mRowAdapter;
    private VodAdapter mGridAdapter;
    private CustomScroller mScroller;
    /** 分类 → 已加载的行（切回来直接用） */
    private final Map<String, List<Row>> mRows = new HashMap<>();
    /** 全部行都加载完的分类（中途切走的分类下次重新加载） */
    private final Set<String> mComplete = new HashSet<>();
    /** 切换分类 / 退出时 +1，作废后台还没做完的请求 */
    private volatile int mToken;
    private Class mType;

    public static void start(Context context, String key) {
        context.startActivity(new Intent(context, PlatformActivity.class).putExtra("key", key));
    }

    private static void startGrid(Context context, String key, String typeId, String title, HashMap<String, String> extend) {
        Intent intent = new Intent(context, PlatformActivity.class);
        intent.putExtra("key", key);
        intent.putExtra("typeId", typeId);
        intent.putExtra("title", title);
        intent.putExtra("extend", extend);
        context.startActivity(intent);
    }

    private String getKey() {
        return getIntent().getStringExtra("key");
    }

    private boolean isGrid() {
        return getIntent().hasExtra("typeId");
    }

    @Override
    protected ViewBinding getBinding() {
        return mBinding = ActivityPlatformBinding.inflate(getLayoutInflater());
    }

    @Override
    public void setSupportActionBar(@Nullable Toolbar toolbar) {
        super.setSupportActionBar(toolbar);
        getSupportActionBar().setDisplayHomeAsUpEnabled(true);
        getSupportActionBar().setDisplayShowTitleEnabled(false);
    }

    @Override
    protected void initView(Bundle savedInstanceState) {
        mPlatform = Platform.find(getKey());
        if (mPlatform == null) {
            finish();
            return;
        }
        setSupportActionBar(mBinding.toolbar);
        mBinding.toolbar.setNavigationOnClickListener(v -> finish());
        if (isGrid()) initGrid();
        else initRows();
    }

    // ===== 行模式 =====

    private void initRows() {
        mBinding.brand.setText(mPlatform.getWordmark());
        mBinding.brand.setTextColor(mPlatform.getColor());
        mHome = mPlatform.home();
        mBinding.type.setAdapter(mTypeAdapter = new TypeAdapter(this));
        mTypeAdapter.setItems(mHome.getTypes());
        mBinding.recycler.setLayoutManager(new LinearLayoutManager(this));
        mBinding.recycler.setAdapter(mRowAdapter = new MobileHomeAdapter(this, row -> startGrid(this, getKey(), mType.getTypeId(), row.title(), row.extend())));
        if (!mHome.getTypes().isEmpty()) showType(mHome.getTypes().get(0));
    }

    @Override
    public void onItemClick(int position, Class item) {
        mTypeAdapter.setSelected(position);
        mBinding.type.smoothScrollToPosition(position);
        showType(item);
    }

    private void showType(Class type) {
        if (mType == type) return;
        mType = type;
        int token = ++mToken;
        List<Row> cached = mComplete.contains(type.getTypeId()) ? mRows.get(type.getTypeId()) : null;
        // 换一个新列表实例：MobileHomeAdapter.submit 按「前缀相同」判断是追加还是整体刷新
        mRowAdapter.submit(cached == null ? new ArrayList<>() : new ArrayList<>(cached));
        mBinding.recycler.scrollToPosition(0);
        if (cached != null) {
            mBinding.progressLayout.showContent();
            return;
        }
        mBinding.progressLayout.showProgress();
        List<LibraryPlanner.Row> plan = LibraryPlanner.plan(type.getTypeName(), type.getFilters());
        List<Row> loaded = new ArrayList<>();
        mRows.put(type.getTypeId(), loaded);
        EXECUTOR.submit(() -> loadRows(token, type, plan, loaded));
    }

    /** 后台按顺序取每一行的第一页，取到一行就显示一行；分类内同一部片只出现一次 */
    private void loadRows(int token, Class type, List<LibraryPlanner.Row> plan, List<Row> loaded) {
        Set<String> seen = new HashSet<>();
        for (LibraryPlanner.Row row : plan) {
            if (token != mToken) return;
            try {
                Result result = Platform.category(getKey(), type.getTypeId(), "1", row.extend);
                List<Vod> items = new ArrayList<>();
                for (Vod vod : result.getList()) if (items.size() < ROW_ITEMS && seen.add(vod.getName())) items.add(vod);
                if (items.size() < MIN_ROW_ITEMS) continue;
                Row item = new Row(row.title, null, items, row.extend, false);
                App.post(() -> {
                    if (token != mToken) return;
                    loaded.add(item);
                    mRowAdapter.submit(new ArrayList<>(loaded));
                    mBinding.progressLayout.showContent();
                });
            } catch (Exception e) {
                e.printStackTrace();
            }
        }
        App.post(() -> {
            if (token != mToken) return;
            if (!loaded.isEmpty()) mComplete.add(type.getTypeId());
            else mBinding.progressLayout.showEmpty();
        });
    }

    // ===== 网格模式（行的「查看全部」）=====

    private void initGrid() {
        mBinding.type.setVisibility(View.GONE);
        mBinding.brand.setText(getIntent().getStringExtra("title"));
        mBinding.brand.setTextSize(20);
        Style style = Style.rect();
        mBinding.recycler.setPadding(ResUtil.dp2px(8), 0, ResUtil.dp2px(8), mBinding.recycler.getPaddingBottom());
        mBinding.recycler.setLayoutManager(new GridLayoutManager(this, Product.getColumn(this, style)));
        mBinding.recycler.setAdapter(mGridAdapter = new VodAdapter(this, style, Product.getSpec(this, style)));
        mBinding.recycler.addOnScrollListener(mScroller = new CustomScroller(this));
        mBinding.progressLayout.showProgress();
        loadPage(1);
    }

    @Override
    public boolean onLoadMore(String page) {
        if (!isGrid()) return false;
        loadPage(Integer.parseInt(page));
        return true;
    }

    @SuppressWarnings("unchecked")
    private void loadPage(int page) {
        int token = mToken;
        String typeId = getIntent().getStringExtra("typeId");
        HashMap<String, String> extend = (HashMap<String, String>) getIntent().getSerializableExtra("extend");
        EXECUTOR.submit(() -> {
            Result result;
            try {
                result = Platform.category(getKey(), typeId, String.valueOf(page), extend);
            } catch (Exception e) {
                result = Result.empty();
            }
            Result finalResult = result;
            App.post(() -> {
                if (token != mToken) return;
                mScroller.endLoading(finalResult);
                if (page == 1) mBinding.progressLayout.showContent(true, finalResult.getList().size());
                if (!finalResult.getList().isEmpty()) mGridAdapter.addAll(finalResult.getList());
                mBinding.recycler.post(() -> mScroller.checkMore(mBinding.recycler));
            });
        });
    }

    // ===== 点击 =====

    @Override
    public void onItemClick(Vod item) {
        // vod_id 是「msearch:片名」：播放页按片名全站找片、自动播第一个，底部可换其他站点
        VideoActivity.start(this, getKey(), item.getId(), item.getName(), item.getPic());
    }

    @Override
    public boolean onLongClick(Vod item) {
        SearchActivity.start(this, item.getName());
        return true;
    }

    @Override
    protected void onDestroy() {
        mToken++;
        super.onDestroy();
    }
}
