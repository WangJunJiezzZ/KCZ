package com.fongmi.android.tv.playback.vod;

import com.fongmi.android.tv.api.config.VodConfig;
import com.fongmi.android.tv.bean.Flag;
import com.fongmi.android.tv.bean.Result;
import com.fongmi.android.tv.bean.Site;
import com.fongmi.android.tv.bean.Vod;

import java.util.ArrayList;
import java.util.List;

class VodFallbackPolicy {

    private final VodPlaybackController controller;
    private final VodPlaybackState state;
    private final VodPlaybackHost host;

    VodFallbackPolicy(VodPlaybackController controller, VodPlaybackState state, VodPlaybackHost host) {
        this.controller = controller;
        this.state = state;
        this.host = host;
    }

    void playbackError() {
        fallbackToNextLineOrSource();
    }

    void emptyFlag() {
        fallbackToNextLineOrSource();
    }

    void emptyDetail() {
        fallbackToNextSource(false);
    }

    void manualSwitchSource() {
        fallbackToNextSource(true);
    }

    /** 二次开发：后台自动搜（只填底部换源列表）时用严格匹配，免得混进「《片名》解说/歌曲」之类的无关结果 */
    private boolean strictMatch;

    void search(String keyword, boolean autoFallback) {
        search(keyword, autoFallback, false);
    }

    void searchQuietly(String keyword) {
        search(keyword, false, true);
    }

    /** 二次开发：这次搜索是不是从「按片名找片」（msearch:）发起的 */
    private boolean searchFromIndex;

    private void search(String keyword, boolean autoFallback, boolean strict) {
        strictMatch = strict;
        searchFromIndex = host.getVodId().startsWith(VodPlaybackController.SEARCH_PREFIX);
        state.getSources().clear();
        state.setSearchKeyword(keyword);
        state.setAutoFallback(autoFallback);
        state.setSelectFirstSource(autoFallback);
        host.onSearchStarted(keyword);
        host.requestSearch(getSearchableSites(), keyword);
    }

    void onSearchResult(Result result) {
        List<Vod> items = new ArrayList<>(result.getList());
        items.removeIf(this::mismatch);
        // 二次开发：各站结果分批到达，要累积（原来每批覆盖，界面却是追加，换源列表会丢项、重复）
        state.addSources(items);
        host.renderSources(state.getSources());
        if (state.isSelectFirstSource()) nextSource();
        if (items.isEmpty()) return;
        host.onSearchResult();
    }

    private void fallbackToNextLineOrSource() {
        if (!host.isSiteChangeable()) return;
        if (fallbackToNextLine()) return;
        fallbackToNextSource(false);
    }

    private boolean fallbackToNextLine() {
        // 二次开发：记下失败的线路，只往后找没失败过的（原版只取下一条，坏线路会被焦点回调选回来，造成来回打转）
        state.addFailedFlag(state.getFlag().getFlag());
        List<Flag> flags = state.getFlags();
        for (int i = state.getFlagPosition() + 1; i < flags.size(); i++) {
            Flag flag = flags.get(i);
            if (state.isFailedFlag(flag.getFlag())) continue;
            host.showSwitchLine(flag);
            controller.selectFlag(flag);
            return true;
        }
        return false;
    }

    private void fallbackToNextSource(boolean force) {
        if (!state.hasSources()) search(host.getVodName(), true);
        else if (state.isAutoFallback() || force) nextSource();
    }

    private void nextSource() {
        if (!state.hasSources()) return;
        Vod item = state.removeFirstSource();
        host.renderSources(state.getSources());
        host.showSwitchSource(item);
        state.addFailedId(host.getVodId());
        state.setSelectFirstSource(false);
        controller.fallbackSource(item);
    }

    private List<Site> getSearchableSites() {
        List<Site> sites = new ArrayList<>();
        for (Site site : VodConfig.get().getSites()) if (isPass(site)) sites.add(site);
        return sites;
    }

    private boolean isPass(Site item) {
        // 二次开发：从首页索引站点进来（msearch:）本来就要全站找片，不受 changeable 限制；
        // 很多配置把所有站都设成 changeable=0，不放开的话一个站都搜不到。播放失败的自动换源仍然遵守 changeable
        boolean fromIndex = host.getVodId().startsWith(VodPlaybackController.SEARCH_PREFIX);
        if (state.isAutoFallback() && !fromIndex && !item.isChangeable()) return false;
        return item.isSearchable();
    }

    private boolean mismatch(Vod item) {
        if (host.getVodId().equals(item.getId())) return true;
        if (state.hasFailedId(item.getId())) return true;
        // 二次开发：按片名找片（索引站 / 平台栏目）时片名来自片单，站点常带「第五季」「4K」之类后缀，放宽成同名 + 少量后缀
        // （第一个结果一到就切过去了，vodId 不再是 msearch:，所以用开始搜索时记下的标记）
        if (state.isAutoFallback() && searchFromIndex) return !isSameShow(item.getName(), state.getSearchKeyword());
        if (state.isAutoFallback()) return !item.getName().equals(state.getSearchKeyword());
        if (strictMatch) return !isSameTitle(item.getName(), state.getSearchKeyword());
        return !item.getName().contains(state.getSearchKeyword());
    }

    /** 去掉书名号、标点、空格后片名相同，或只多几个字（如「（85集）」「4K」） */
    static boolean isSameTitle(String name, String keyword) {
        String n = normalize(name);
        String k = normalize(keyword);
        return !k.isEmpty() && n.startsWith(k) && n.length() - k.length() <= 6;
    }

    /** 季数 / 画质 / 语言 / 集数这类后缀，可以重复出现，如「第五季4K国语」 */
    private static final java.util.regex.Pattern SHOW_SUFFIX = java.util.regex.Pattern.compile(
            "(第?[0-9一二三四五六七八九十]{1,3}[季部]|s\\d{1,2}|season\\d{1,2}|\\d{1,2}|(19|20)\\d{2}|4k|8k|1080p|2160p|hd|蓝光|高清|超清|国语|粤语|英语|中字|双语|完结|全\\d{1,4}集|\\d{1,4}集|剧版|电视剧|美剧|韩剧|日剧|英剧)*");

    /**
     * 二次开发：按片名找片（索引站 / 平台栏目）用。片名相同，或只多了季数 / 画质 / 语言之类的后缀才算同一部；
     * 「孤国春秋：七王丧钟」这种带副标题的是另一部（系列电影），不算。
     */
    static boolean isSameShow(String name, String keyword) {
        String n = normalize(name);
        String k = normalize(keyword);
        return !k.isEmpty() && n.startsWith(k) && SHOW_SUFFIX.matcher(n.substring(k.length())).matches();
    }

    private static String normalize(String text) {
        if (text == null) return "";
        StringBuilder sb = new StringBuilder(text.length());
        text.codePoints().filter(Character::isLetterOrDigit).forEach(sb::appendCodePoint);
        return sb.toString().toLowerCase(java.util.Locale.ROOT);
    }
}
