package com.fongmi.android.tv.ui.activity;

import android.annotation.SuppressLint;
import android.app.SearchManager;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.RenderEffect;
import android.graphics.Shader;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.KeyEvent;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import android.view.ViewParent;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.splashscreen.SplashScreen;
import androidx.leanback.widget.ArrayObjectAdapter;
import androidx.leanback.widget.FocusHighlight;
import androidx.leanback.widget.HorizontalGridView;
import androidx.leanback.widget.ItemBridgeAdapter;
import androidx.leanback.widget.ListRow;
import androidx.leanback.widget.ObjectAdapter;
import androidx.core.content.ContextCompat;
import androidx.leanback.widget.OnChildViewHolderSelectedListener;
import androidx.leanback.widget.VerticalGridView;
import androidx.lifecycle.ViewModelProvider;
import androidx.recyclerview.widget.RecyclerView;
import androidx.viewbinding.ViewBinding;

import com.bumptech.glide.Glide;
import com.bumptech.glide.RequestBuilder;
import com.bumptech.glide.load.DataSource;
import com.bumptech.glide.load.engine.GlideException;
import com.bumptech.glide.request.RequestListener;
import com.bumptech.glide.request.target.Target;
import com.bumptech.glide.load.resource.drawable.DrawableTransitionOptions;
import com.bumptech.glide.request.transition.DrawableCrossFadeFactory;
import com.fongmi.android.tv.App;
import com.fongmi.android.tv.Product;
import com.fongmi.android.tv.R;
import com.fongmi.android.tv.Updater;
import com.fongmi.android.tv.api.SiteApi;
import com.fongmi.android.tv.api.config.LiveConfig;
import com.fongmi.android.tv.api.config.VodConfig;
import com.fongmi.android.tv.api.config.WallConfig;
import com.fongmi.android.tv.bean.Cache;
import com.fongmi.android.tv.bean.Config;
import com.fongmi.android.tv.bean.Filter;
import com.fongmi.android.tv.bean.Func;
import com.fongmi.android.tv.bean.History;
import com.fongmi.android.tv.bean.HomeMore;
import com.fongmi.android.tv.bean.HomeRowTitle;
import com.fongmi.android.tv.bean.Result;
import com.fongmi.android.tv.bean.Site;
import com.fongmi.android.tv.bean.Style;
import com.fongmi.android.tv.bean.Vod;
import com.fongmi.android.tv.databinding.ActivityHomeBinding;
import com.fongmi.android.tv.db.AppDatabase;
import com.fongmi.android.tv.event.CastEvent;
import com.fongmi.android.tv.event.ConfigEvent;
import com.fongmi.android.tv.event.RefreshEvent;
import com.fongmi.android.tv.event.ServerEvent;
import com.fongmi.android.tv.impl.Callback;
import com.fongmi.android.tv.model.SiteViewModel;
import com.fongmi.android.tv.player.extractor.Source;
import com.fongmi.android.tv.server.Server;
import com.fongmi.android.tv.service.DLNARendererService;
import com.fongmi.android.tv.service.PlaybackService;
import com.fongmi.android.tv.ui.adapter.BaseDiffCallback;
import com.fongmi.android.tv.ui.base.BaseActivity;
import com.fongmi.android.tv.ui.custom.Billboard;
import com.fongmi.android.tv.ui.custom.CustomRowPresenter;
import com.fongmi.android.tv.ui.custom.CustomSelector;
import com.fongmi.android.tv.ui.custom.CustomTitleView;
import com.fongmi.android.tv.ui.custom.StartupVideo;
import com.fongmi.android.tv.ui.dialog.SiteDialog;
import com.fongmi.android.tv.ui.presenter.FuncPresenter;
import com.fongmi.android.tv.ui.presenter.HeaderPresenter;
import com.fongmi.android.tv.ui.presenter.HistoryPresenter;
import com.fongmi.android.tv.ui.presenter.HomeHeaderPresenter;
import com.fongmi.android.tv.ui.presenter.HomePosterPresenter;
import com.fongmi.android.tv.ui.presenter.HomePlatformPresenter;
import com.fongmi.android.tv.ui.presenter.HomeRailPresenter;
import com.fongmi.android.tv.ui.presenter.HomeResumePresenter;
import com.fongmi.android.tv.ui.presenter.ProgressPresenter;
import com.fongmi.android.tv.ui.presenter.VodPresenter;
import com.fongmi.android.tv.utils.Backdrop;
import com.fongmi.android.tv.utils.Clock;
import com.fongmi.android.tv.utils.FileChooser;
import com.fongmi.android.tv.utils.HomeRowPlanner;
import com.fongmi.android.tv.utils.ImgUtil;
import com.fongmi.android.tv.utils.KeyUtil;
import com.fongmi.android.tv.utils.Notify;
import com.fongmi.android.tv.utils.Platform;
import com.fongmi.android.tv.utils.PermissionUtil;
import com.fongmi.android.tv.utils.ResUtil;
import com.fongmi.android.tv.utils.Task;
import com.fongmi.android.tv.utils.UrlUtil;
import com.fongmi.android.tv.utils.Util;
import com.github.catvod.net.OkHttp;
import com.google.common.collect.Lists;

import org.greenrobot.eventbus.Subscribe;
import org.greenrobot.eventbus.ThreadMode;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.List;
import java.util.Optional;
import java.util.Set;

public class HomeActivity extends BaseActivity implements CustomTitleView.Listener, HomePosterPresenter.Listener, FuncPresenter.OnClickListener, HomeResumePresenter.Listener, HomePlatformPresenter.Listener {

    private ActivityHomeBinding mBinding;
    private ArrayObjectAdapter mHistoryAdapter;
    private ArrayObjectAdapter mFuncAdapter;
    private ArrayObjectAdapter mAdapter;
    private HomeResumePresenter mPresenter;
    private HomeRailPresenter mRailPresenter;
    private SiteViewModel mViewModel;
    /** 二次开发：顶部大图区（和片库共用） */
    private Billboard mBillboard;
    private volatile int mRowsToken;
    private boolean mRailExpanded;
    private boolean mStartupFinished;
    private boolean mBootLive;
    private Result mResult;
    private Clock mClock;

    private Site getHome() {
        return VodConfig.get().getHome();
    }

    private Config getConfig() {
        return VodConfig.get().getConfig();
    }

    @Override
    protected ViewBinding getBinding() {
        return mBinding = ActivityHomeBinding.inflate(getLayoutInflater());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        checkAction(intent);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        super.onCreate(savedInstanceState);
        StartupVideo.play(this, mBinding.getRoot(), savedInstanceState, () -> {
            mStartupFinished = true;
            PermissionUtil.requestNotify(this);
            initConfig();
            Updater.create().start(this);
            if (mBootLive) LiveActivity.start(this);
        });
    }

    @Override
    protected void onSaveInstanceState(@NonNull Bundle outState) {
        outState.putBoolean(StartupVideo.PENDING, !mStartupFinished);
        super.onSaveInstanceState(outState);
    }

    @Override
    protected void initView(Bundle savedInstanceState) {
        mResult = Result.empty();
        mClock = Clock.create(mBinding.clock);
        mBinding.progressLayout.showProgress();
        DLNARendererService.start(this);
        mBillboard = new Billboard(this, mBinding.backdrop, mBinding.keyart, (View) mBinding.billTitle.getParent(), mBinding.kicker, mBinding.billTitle, mBinding.billMeta, mBinding.billDesc);
        setRecyclerView();
        setViewModel();
        setAdapter();
        setTitle();
        setLogo();
    }

    @Override
    protected void initEvent() {
        mBinding.title.setListener(this);
        // 二次开发：右上角首页源获得焦点时变亮，让人知道可以按 ←/→ 切换
        mBinding.title.setOnFocusChangeListener((v, hasFocus) -> mBinding.title.setTextColor(hasFocus ? 0xFFFFFFFF : ContextCompat.getColor(this, R.color.home_text_dim)));
        mBinding.recycler.addOnChildViewHolderSelectedListener(new OnChildViewHolderSelectedListener() {
            @Override
            public void onChildViewHolderSelected(@NonNull RecyclerView parent, @Nullable RecyclerView.ViewHolder child, int position, int subposition) {
                if (mPresenter.isDelete()) setHistoryDelete(false);
                mBillboard.setDimmed(rowsBefore(mAdapter, position) >= 2);
            }
        });
        // 左侧导航获得焦点时展开（显示文字 + 深色面板），离开时收起
        mBinding.getRoot().getViewTreeObserver().addOnGlobalFocusChangeListener((oldFocus, newFocus) -> setRailExpanded(mBinding.rail.hasFocus()));
    }

    // ===== 二次开发：奈飞风格首页 =====

    @Override
    protected boolean customWall() {
        return false;
    }

    private void setRailExpanded(boolean expanded) {
        if (mRailExpanded == expanded) return;
        mRailExpanded = expanded;
        mRailPresenter.setExpanded(expanded);
        mBinding.rail.setBackgroundColor(expanded ? 0xF20B0B0B : 0x00000000);
        mFuncAdapter.notifyArrayItemRangeChanged(0, mFuncAdapter.size());
    }

    @Override
    public void onFocus(Vod item) {
        mBillboard.show(item.getSite() != null ? item.getSiteName() : getHome().getName(), item);
        prefetchNeighbors(item);
    }

    // ===== 二次开发：预加载焦点旁边的剧照，移过去时直接从内存显示（奈飞式即时切换） =====
    private static final int[] PREFETCH_OFFSETS = {1, 2, 3, -1};

    private void prefetchNeighbors(Vod item) {
        int pos = mBinding.recycler.getSelectedPosition();
        if (pos < 0 || pos >= mAdapter.size() || !(mAdapter.get(pos) instanceof ListRow row)) return;
        ObjectAdapter items = row.getAdapter();
        int index = -1;
        for (int i = 0; i < items.size(); i++) {
            if (items.get(i) == item) {
                index = i;
                break;
            }
        }
        if (index < 0) return;
        for (int offset : PREFETCH_OFFSETS) {
            int i = index + offset;
            if (i < 0 || i >= items.size() || !(items.get(i) instanceof Vod vod)) continue;
            mBillboard.prefetch(vod);
        }
    }

    @Override
    public void onFocus(History item) {
        String meta = Billboard.joinMeta(item.getSiteName(), item.getVodRemarks());
        mBillboard.show(getString(R.string.home_nf_resume_kicker), item.getVodName(), meta, "", null, item.getVodPic(), "");
    }

    /** 二次开发：焦点所在行前面有几行卡片（行标题不算）；翻到第三行起把大图区压暗 */
    private static int rowsBefore(ObjectAdapter adapter, int position) {
        int count = 0;
        for (int i = 0; adapter != null && i < Math.min(position, adapter.size()); i++) if (adapter.get(i) instanceof ListRow) count++;
        return count;
    }

    private static boolean isFirstInRow(View focused) {
        if (focused == null) return false;
        View child = focused;
        ViewParent parent = focused.getParent();
        while (parent instanceof View && !(parent instanceof HorizontalGridView)) {
            child = (View) parent;
            parent = parent.getParent();
        }
        return parent instanceof HorizontalGridView grid && grid.getChildAdapterPosition(child) == 0;
    }

    private void checkAction(Intent intent) {
        if (Intent.ACTION_SEND.equals(intent.getAction())) {
            VideoActivity.push(this, intent.getStringExtra(Intent.EXTRA_TEXT));
        } else if (Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null) {
            PermissionUtil.requestFile(this, allGranted -> checkType(intent));
        } else if (Intent.ACTION_SEARCH.equals(intent.getAction())) {
            String keyword = intent.getStringExtra(SearchManager.QUERY);
            if (!TextUtils.isEmpty(keyword)) SearchActivity.start(this, keyword);
        }
    }

    private void checkType(Intent intent) {
        if ("text/plain".equals(intent.getType()) || UrlUtil.path(intent.getData()).endsWith(".m3u")) {
            loadLive("file:/" + FileChooser.getPathFromUri(intent.getData()));
        } else {
            VideoActivity.push(this, intent.getData().toString());
        }
    }

    @SuppressLint("RestrictedApi")
    private void setRecyclerView() {
        CustomSelector selector = new CustomSelector();
        selector.addPresenter(Integer.class, new HomeHeaderPresenter());
        selector.addPresenter(HomeRowTitle.class, new HomeHeaderPresenter());
        selector.addPresenter(String.class, new ProgressPresenter());
        selector.addPresenter(Vod.class, new HomePosterPresenter(this));
        selector.addPresenter(ListRow.class, new CustomRowPresenter(12, FocusHighlight.ZOOM_FACTOR_SMALL, HorizontalGridView.FOCUS_SCROLL_ALIGNED), HomePosterPresenter.class);
        selector.addPresenter(ListRow.class, new CustomRowPresenter(12, FocusHighlight.ZOOM_FACTOR_SMALL, HorizontalGridView.FOCUS_SCROLL_ALIGNED), HomeResumePresenter.class);
        selector.addPresenter(ListRow.class, new CustomRowPresenter(12, FocusHighlight.ZOOM_FACTOR_SMALL, HorizontalGridView.FOCUS_SCROLL_ALIGNED), HomePlatformPresenter.class);
        mBinding.recycler.setAdapter(new ItemBridgeAdapter(mAdapter = new ArrayObjectAdapter(selector)));
        mBinding.recycler.setVerticalSpacing(ResUtil.dp2px(8));
        // 当前行贴顶：焦点行的顶部固定在内容区顶部下方 30dp（留给行标题），上一行完整移出画面
        mBinding.recycler.setWindowAlignment(VerticalGridView.WINDOW_ALIGN_NO_EDGE);
        mBinding.recycler.setWindowAlignmentOffsetPercent(VerticalGridView.WINDOW_ALIGN_OFFSET_PERCENT_DISABLED);
        mBinding.recycler.setWindowAlignmentOffset(ResUtil.dp2px(30));
        mBinding.recycler.setItemAlignmentOffsetPercent(0);
        mBinding.rail.setAdapter(new ItemBridgeAdapter(mFuncAdapter = new ArrayObjectAdapter(mRailPresenter = new HomeRailPresenter(this))));
        mBinding.rail.setVerticalSpacing(ResUtil.dp2px(6));
    }

    private void setViewModel() {
        mViewModel = new ViewModelProvider(this).get(SiteViewModel.class);
        mViewModel.getResult().observe(this, result -> {
            mAdapter.remove("progress");
            addVideo(mResult = result);
            loadCategoryRows(result);
            Cache.clear().put(result);
        });
    }

    private void setAdapter() {
        mHistoryAdapter = new ArrayObjectAdapter(mPresenter = new HomeResumePresenter(this));
        mAdapter.add(R.string.home_nf_history);
        // 二次开发：「平台精选」放在继续观看下面、热门推荐上面（不随首页刷新重建）
        addPlatformRow();
        mAdapter.add(R.string.home_nf_recommend);
    }

    private void setTitle() {
        List<String> items = Arrays.asList(getHome().getName(), getConfig().getName(), getString(R.string.app_name));
        Optional<String> optional = items.stream().filter(s -> !TextUtils.isEmpty(s)).findFirst();
        optional.ifPresent(s -> mBinding.title.setText(s));
    }

    private void initConfig() {
        VodConfig.get().init().load(getCallback());
        LiveConfig.get().init().load();
        WallConfig.get().init();
    }

    private Callback getCallback() {
        return new Callback() {
            @Override
            public void success() {
                showContent();
            }

            @Override
            public void error(String msg) {
                Notify.show(msg);
                showContent();
            }
        };
    }

    private void showContent() {
        mBinding.progressLayout.showContent();
        checkAction(getIntent());
        setFocus();
    }

    private void loadLive(String url) {
        LiveConfig.load(Config.find(url, 1), new Callback() {
            @Override
            public void success() {
                LiveActivity.start(getActivity());
            }
        });
    }

    private void setFocus() {
        mBinding.title.setSelected(true);
        App.post(() -> mBinding.title.setFocusable(true), 500);
        if (!mBinding.title.hasFocus()) mBinding.recycler.requestFocus();
        // 二次开发：首页没有任何海报（还没填配置 / 加载失败）时，焦点交给左侧导航，避免遥控器无响应
        App.post(() -> {
            if (getCurrentFocus() == null) mBinding.rail.requestFocus();
        }, 300);
    }

    private void getVideo() {
        mRowsToken++;
        mResult = Result.empty();
        int index = getRecommendIndex();
        boolean gone = mAdapter.indexOf("progress") == -1;
        boolean hasItem = gone && mAdapter.size() > index;
        if (hasItem) mAdapter.removeItems(index, mAdapter.size() - index);
        if (gone) mAdapter.add("progress");
        mViewModel.homeContent();
    }

    // ===== 二次开发：首页按分类分行（电影 / 剧集 / 动漫 …）=====
    // 后台按顺序逐个取每个分类的第一页，取到一个就加一行；刷新或切换源时 token 变化，作废旧任务

    private static final int MAX_CATEGORY_ROWS = 10;
    /** 分类行用独立单线程加载：慢站点每个分类可能要等十几秒，不能占着 App 公共任务池 */
    private static final ExecutorService ROWS_EXECUTOR = Executors.newSingleThreadExecutor();

    /** 去重后少于这么多部就不成行 */
    private static final int MIN_ROW_ITEMS = 4;
    /** 首页站缺某类型时，最多试几个专门站 */
    private static final int MAX_GENRE_SITES = 3;

    /**
     * 首页按类型分行（规则见 HomeRowPlanner）：
     * 1. 热门电影 / 热门剧集 / 热门综艺 / 动漫 / 短剧 各一行，优先用首页站的分类，没有就去专门站补；
     * 2. 首页站里不属于这几类的分类（如纪录片、体育）照常各一行；
     * 同一部片子只在首页出现一次（热门推荐行里有的也不再出现）。
     * 片单型站（indexs=1，如饭太硬默认首页）也照样分行：点条目时 onItemClick 会转去全网搜索。
     */
    private void loadCategoryRows(Result home) {
        int token = ++mRowsToken;
        Site site = getHome();
        List<com.fongmi.android.tv.bean.Class> types = new ArrayList<>(home.getTypes());
        List<Site> sites = new ArrayList<>(VodConfig.get().getSites());
        Set<String> seen = new HashSet<>();
        for (Vod vod : home.getList()) seen.add(vod.getName());
        mBrowseItems.clear();
        ROWS_EXECUTOR.submit(() -> {
            int count = 0;
            for (HomeRowPlanner.Genre genre : HomeRowPlanner.Genre.values()) {
                if (token != mRowsToken) return;
                if (count >= MAX_CATEGORY_ROWS) break;
                com.fongmi.android.tv.bean.Class type = HomeRowPlanner.pick(types, genre);
                boolean added = type != null && loadRow(token, site, home, type, genre.title, seen);
                if (!added) added = loadGenreFromOtherSite(token, sites, site, genre, seen);
                if (added) count++;
            }
            for (com.fongmi.android.tv.bean.Class type : types) {
                if (token != mRowsToken) return;
                if (count >= MAX_CATEGORY_ROWS) break;
                if (HomeRowPlanner.genreOf(type.getTypeName()) != null) continue;
                if (loadRow(token, site, home, type, type.getTypeName(), seen)) count++;
            }
            // 主线程按投递顺序执行，这一步一定排在所有分类行之后
            App.post(() -> addBrowseRow(token, site, home));
        });
    }

    // ===== 二次开发：首页最底部「浏览全部」行：各分类行的入口 + 全部分类，翻到底不再是一片空白 =====
    private final List<HomeMore> mBrowseItems = new ArrayList<>();

    private void addBrowseRow(int token, Site site, Result home) {
        if (token != mRowsToken) return;
        List<HomeMore> items = new ArrayList<>(mBrowseItems);
        if (!home.getTypes().isEmpty()) items.add(new HomeMore(site.getKey(), home, null, getString(R.string.home_browse_all)));
        if (items.isEmpty()) return;
        ArrayObjectAdapter adapter = new ArrayObjectAdapter(new HomePosterPresenter(this));
        for (HomeMore item : items) adapter.add(item.asBrowse());
        mAdapter.add(new HomeRowTitle(getString(R.string.home_browse)));
        mAdapter.add(new ListRow(adapter));
    }

    /**
     * 首页站没有该类型时：先去名字带该类型的专门站（如「巴士┃动漫」「短剧┃小猫」）取一行，
     * 没有专门站再到综合影视站（如「爱看┃采集」）的分类里找该类型。各最多试 MAX_GENRE_SITES 个站。
     */
    private boolean loadGenreFromOtherSite(int token, List<Site> sites, Site home, HomeRowPlanner.Genre genre, Set<String> seen) {
        if (loadGenreFrom(token, HomeRowPlanner.sitesFor(sites, genre, home), genre, true, seen)) return true;
        return loadGenreFrom(token, HomeRowPlanner.generalSites(sites, home), genre, false, seen);
    }

    /** dedicated：专门站找不到同名分类时，用它的第一个分类（专门站的第一个分类通常就是该类型） */
    private boolean loadGenreFrom(int token, List<Site> candidates, HomeRowPlanner.Genre genre, boolean dedicated, Set<String> seen) {
        int tried = 0;
        for (Site site : candidates) {
            if (token != mRowsToken || tried++ >= MAX_GENRE_SITES) return false;
            try {
                Result result = SiteApi.homeContent(site);
                List<com.fongmi.android.tv.bean.Class> types = result.getTypes();
                com.fongmi.android.tv.bean.Class type = HomeRowPlanner.pick(types, genre);
                if (type == null && dedicated && !types.isEmpty()) type = types.get(0);
                if (type != null && loadRow(token, site, result, type, genre.title, seen)) return true;
            } catch (Throwable e) {
                e.printStackTrace();
            }
        }
        return false;
    }

    /** 取某站某分类第一页、去重后加一行；成功返回 true（后台线程调用） */
    private boolean loadRow(int token, Site site, Result result, com.fongmi.android.tv.bean.Class type, String title, Set<String> seen) {
        try {
            // 和原版点播页一样，带上该分类每个筛选条件的默认值（部分源不带会报错）
            HashMap<String, String> extend = getDefaultExtend(result.getFilters().get(type.getTypeId()));
            List<Vod> items = new ArrayList<>();
            for (Vod vod : SiteApi.categoryContent(site.getKey(), type.getTypeId(), "1", !extend.isEmpty(), extend).getList()) {
                if (!seen.add(vod.getName())) continue;
                vod.setSite(site); // 点击时用它所在的站打开（动漫、短剧行可能来自别的站）
                items.add(vod);
            }
            if (items.size() < MIN_ROW_ITEMS) return false;
            HomeMore more = new HomeMore(site.getKey(), result, type.getTypeId(), title);
            App.post(() -> addCategoryRow(token, title, items, more));
            return true;
        } catch (Throwable e) {
            e.printStackTrace();
            return false;
        }
    }

    private static HashMap<String, String> getDefaultExtend(List<Filter> filters) {
        HashMap<String, String> extend = new HashMap<>();
        if (filters == null) return extend;
        for (Filter filter : filters) if (!TextUtils.isEmpty(filter.getInit())) extend.put(filter.getKey(), filter.getInit());
        return extend;
    }

    private void addCategoryRow(int token, String title, List<Vod> items, HomeMore more) {
        if (token != mRowsToken) return;
        ArrayObjectAdapter adapter = new ArrayObjectAdapter(new HomePosterPresenter(this));
        adapter.addAll(0, items);
        adapter.add(more);
        mAdapter.add(new HomeRowTitle(title));
        mAdapter.add(new ListRow(adapter));
        mBrowseItems.add(more);
    }

    // ===== 二次开发：「平台精选」行（奈飞等），放在继续观看下面、热门推荐上面；片单来自 TMDB，见 Platform =====

    private void addPlatformRow() {
        List<Platform> items = Platform.all();
        if (items.isEmpty()) return;
        ArrayObjectAdapter adapter = new ArrayObjectAdapter(new HomePlatformPresenter(this));
        adapter.addAll(0, items);
        mAdapter.add(new HomeRowTitle(getString(R.string.home_platform)));
        mAdapter.add(new ListRow(adapter));
    }

    @Override
    public void onPlatformClick(Platform item) {
        LibraryActivity.start(this, item.getKey(), item.home(), null);
    }

    @Override
    public void onPlatformFocus(Platform item) {
        // 封面在卡片显示时就开始取了，聚焦时基本已在缓存里（同步回调）
        item.cover(url -> {
            if (url.isEmpty()) return;
            mBillboard.show(getString(R.string.home_platform), item.getWordmark(), item.getSlogan(), getString(R.string.home_platform_desc, item.getName()), url, null, "");
        });
    }

    @Override
    public void onMore(HomeMore item) {
        LibraryActivity.start(this, item.getSiteKey(), item.getResult(), item.getTypeId());
    }

    // 二次开发：推荐内容统一放进一行横向滑动的海报（不再按网格分多行）
    private void addVideo(Result result) {
        List<Vod> items = result.getList();
        if (items.isEmpty()) return;
        ArrayObjectAdapter adapter = new ArrayObjectAdapter(new HomePosterPresenter(this));
        adapter.addAll(0, items);
        mAdapter.add(mAdapter.size(), new ListRow(adapter));
        onFocus(items.get(0));
    }

    private void addGrid(List<Vod> items, Style style) {
        List<ListRow> rows = new ArrayList<>();
        VodPresenter presenter = new VodPresenter(this, style);
        for (List<Vod> part : Lists.partition(items, Product.getColumn(style))) {
            ArrayObjectAdapter adapter = new ArrayObjectAdapter(presenter);
            adapter.addAll(0, part);
            rows.add(new ListRow(adapter));
        }
        mAdapter.addAll(mAdapter.size(), rows);
    }

    private void setFunc() {
        List<Func> items = new ArrayList<>();
        items.add(Func.create(R.string.home_vod));
        items.add(Func.create(R.string.home_history));
        if (LiveConfig.hasUrl()) items.add(Func.create(R.string.home_live));
        items.add(Func.create(R.string.home_search));
        items.add(Func.create(R.string.home_keep));
        items.add(Func.create(R.string.home_push));
        items.add(Func.create(R.string.home_setting));
        mFuncAdapter.setItems(items, new BaseDiffCallback<Func>());
    }

    private void getHistory() {
        getHistory(false);
    }

    private void getHistory(boolean renew) {
        List<History> items = History.get();
        int historyIndex = getHistoryIndex();
        // 二次开发：继续观看和推荐之间夹了「平台精选」，不能再用两个标题的间距判断，直接看标题后面是不是观看记录行
        boolean exist = historyIndex < mAdapter.size() && mAdapter.get(historyIndex) instanceof ListRow row && row.getAdapter() == mHistoryAdapter;
        if (renew) mHistoryAdapter = new ArrayObjectAdapter(mPresenter = new HomeResumePresenter(this));
        if ((items.isEmpty() && exist) || (renew && exist)) mAdapter.removeItems(historyIndex, 1);
        if ((!items.isEmpty() && !exist) || (renew && exist)) mAdapter.add(historyIndex, new ListRow(mHistoryAdapter));
        mHistoryAdapter.setItems(items, new BaseDiffCallback<History>());
    }

    private void setHistoryDelete(boolean delete) {
        mPresenter.setDelete(delete);
        mHistoryAdapter.notifyArrayItemRangeChanged(0, mHistoryAdapter.size());
    }

    private void clearHistory() {
        mAdapter.removeItems(getHistoryIndex(), 1);
        History.clear(VodConfig.getCid());
        mPresenter.setDelete(false);
        mHistoryAdapter.clear();
    }

    private int getHistoryIndex() {
        return mAdapter.indexOf(R.string.home_nf_history) + 1;
    }

    private int getRecommendIndex() {
        return mAdapter.indexOf(R.string.home_nf_recommend) + 1;
    }

    private void setLogo() {
        ImgUtil.logo(mBinding.logo);
    }

    @Subscribe(threadMode = ThreadMode.MAIN)
    public void onConfigEvent(ConfigEvent event) {
        switch (event.type()) {
            case VOD:
                RefreshEvent.history();
                RefreshEvent.home();
                setLogo();
                break;
            case COMMON:
                setFunc();
                break;
            case BOOT:
                if (mStartupFinished) LiveActivity.start(this);
                else mBootLive = true;
                break;
        }
    }

    @Subscribe(threadMode = ThreadMode.MAIN)
    public void onRefreshEvent(RefreshEvent event) {
        switch (event.getType()) {
            case HOME:
                getVideo();
                setTitle();
                break;
            case HISTORY:
                getHistory();
                break;
            case SIZE:
                getVideo();
                getHistory(true);
                break;
        }
    }

    @Subscribe(threadMode = ThreadMode.MAIN)
    public void onServerEvent(ServerEvent event) {
        switch (event.type()) {
            case SEARCH:
                SearchActivity.start(this, event.text());
                break;
            case PUSH:
                VideoActivity.push(this, event.text());
                break;
        }
    }

    @Subscribe(threadMode = ThreadMode.MAIN)
    public void onCastEvent(CastEvent event) {
        if (VodConfig.get().getConfig().equals(event.config())) {
            VideoActivity.cast(this, event.history());
        } else {
            VodConfig.load(event.config(), getCallback(event));
        }
    }

    private Callback getCallback(CastEvent event) {
        return new Callback() {
            @Override
            public void success() {
                onCastEvent(event);
            }

            @Override
            public void error(String msg) {
                Notify.show(msg);
            }
        };
    }

    @Override
    public void onItemClick(Func item) {
        mBackToContent = true;
        if (item.getResId() == R.string.home_vod) LibraryActivity.start(this, getHome().getKey(), mResult, null);
        else if (item.getResId() == R.string.home_history) RecentActivity.start(this);
        else if (item.getResId() == R.string.home_live) LiveActivity.start(this);
        else if (item.getResId() == R.string.home_keep) KeepActivity.start(this);
        else if (item.getResId() == R.string.home_push) PushActivity.start(this);
        else if (item.getResId() == R.string.home_search) SearchActivity.start(this);
        else if (item.getResId() == R.string.home_setting) SettingActivity.start(this);
    }

    @Override
    public void onItemClick(Vod item) {
        // 二次开发：分类行的片子可能来自首页站以外的站（动漫、短剧行），用它所在的站打开
        Site site = item.getSite() != null ? item.getSite() : getHome();
        if (item.isAction()) mViewModel.action(site.getKey(), item.getAction());
        else if (site.isIndex()) CollectActivity.start(this, item.getName());
        else VideoActivity.start(this, site.getKey(), item.getId(), item.getName(), item.getPic());
    }

    @Override
    public boolean onLongClick(Vod item) {
        if (item.isAction()) return false;
        CollectActivity.start(this, item.getName());
        return true;
    }

    @Override
    public void onItemClick(History item) {
        VideoActivity.start(this, item.getSiteKey(), item.getVodId(), item.getVodName(), item.getVodPic());
    }

    @Override
    public void onItemDelete(History item) {
        mHistoryAdapter.remove(item.delete());
        if (mHistoryAdapter.size() > 0) return;
        mAdapter.removeItems(getHistoryIndex(), 1);
        mPresenter.setDelete(false);
    }

    @Override
    public boolean onLongClick() {
        if (mPresenter.isDelete()) clearHistory();
        else setHistoryDelete(true);
        return true;
    }

    @Override
    public void showDialog() {
        SiteDialog.create().show(this);
    }

    @Override
    public void onRefresh() {
        getVideo();
    }

    @Override
    public void setSite(Site item) {
        VodConfig.get().setHome(item);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (KeyUtil.isMenuKey(event)) showDialog();
        // 二次开发：在一行的第一张海报上按 ←，焦点进入左侧导航
        if (KeyUtil.isActionDown(event) && event.getKeyCode() == KeyEvent.KEYCODE_DPAD_LEFT && mBinding.recycler.hasFocus() && isFirstInRow(getCurrentFocus())) return mBinding.rail.requestFocus();
        // 二次开发：在侧边栏按 → 固定回到内容区（按位置找焦点会跳到同一高度的右上角首页源）
        if (KeyUtil.isActionDown(event) && event.getKeyCode() == KeyEvent.KEYCODE_DPAD_RIGHT && mBinding.rail.hasFocus() && getFirstRowIndex() >= 0) return mBinding.recycler.requestFocus();
        if (KeyUtil.isActionDown(event) & KeyUtil.isDownKey(event) && getCurrentFocus() == mBinding.title) return mBinding.recycler.getChildAt(0).requestFocus();
        // 二次开发：在内容区最上面一行按 ↑，焦点到右上角首页源（确认键弹出源列表再选，不能左右直接切）
        // 用行号判断是否在第一行：上一行滚出屏幕后系统找不到它，不能靠「往上找不到焦点」来判断
        if (KeyUtil.isActionDown(event) && KeyUtil.isUpKey(event) && mBinding.recycler.hasFocus() && mBinding.title.isFocusable()
                && mBinding.recycler.getSelectedPosition() <= getFirstRowIndex()) return mBinding.title.requestFocus();
        return super.dispatchKeyEvent(event);
    }

    @Override
    protected void onResume() {
        super.onResume();
        mClock.start();
        restoreContentFocus();
        // 二次开发：在平台页（奈飞等）点了导航里的「片库」：回到首页后由首页打开片库
        if (LibraryActivity.consumeOpenLibrary()) LibraryActivity.start(this, getHome().getKey(), mResult, null);
    }

    /** 第一个海报行（ListRow）在列表里的位置；行标题等不能获得焦点的项不算 */
    private int getFirstRowIndex() {
        for (int i = 0; i < mAdapter.size(); i++) if (mAdapter.get(i) instanceof ListRow) return i;
        return -1;
    }

    // 二次开发：从侧边栏打开片库/设置等页面再返回时，焦点会回到侧边栏按钮上，侧边栏就一直展开。
    // 返回后把焦点交回内容区，侧边栏收起，按 ← 才展开。内容区没有可聚焦的海报时保持原样。
    private boolean mBackToContent;

    private void restoreContentFocus() {
        if (!mBackToContent) return;
        mBackToContent = false;
        App.post(() -> {
            if (mBinding.rail.hasFocus() && mAdapter.size() > 0) mBinding.recycler.requestFocus();
        }, 100);
    }

    @Override
    protected void onPause() {
        super.onPause();
        mClock.stop();
    }

    @Override
    protected void onBackInvoked() {
        if (mBinding.progressLayout.isProgress()) {
            showContent();
        } else if (mPresenter.isDelete()) {
            setHistoryDelete(false);
        } else if (mBinding.recycler.hasFocus() && mBinding.recycler.getSelectedPosition() > getFirstRowIndex()) {
            // 二次开发：先回到第一行再退出。原版判断「位置 != 0」，奈飞改版后第 0 项是不能获得焦点的行标题，
            // 位置永远不是 0，返回键就一直在「回到顶部」、退不出去；焦点在左侧导航 / 右上角源名时直接退出
            mBinding.recycler.setSelectedPositionSmooth(getFirstRowIndex());
        } else {
            if (PlaybackService.isRunning()) Util.moveToBackground(this);
            else super.onBackInvoked();
        }
    }

    @Override
    protected void onDestroy() {
        DLNARendererService.stop(this);
        LiveConfig.get().clear();
        VodConfig.get().clear();
        AppDatabase.backup();
        OkHttp.get().clear();
        Source.get().exit();
        Server.get().stop();
        super.onDestroy();
    }
}
