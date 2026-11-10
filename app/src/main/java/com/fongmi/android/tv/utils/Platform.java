package com.fongmi.android.tv.utils;

import android.os.Build;
import android.text.TextUtils;

import com.fongmi.android.tv.App;
import com.fongmi.android.tv.BuildConfig;
import com.fongmi.android.tv.bean.Class;
import com.fongmi.android.tv.bean.Result;
import com.github.catvod.net.OkHttp;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/**
 * 二次开发：平台栏目（奈飞、HBO、Disney+、Prime Video、Apple TV+）。源站点没有「奈飞」这种分类，片单改从 TMDB 按出品平台取：
 * - 剧集 / 动画 / 纪录片 / 综艺：按播出平台（TMDB network，奈飞 = 213）
 * - 电影：按出品公司（自制电影，TMDB company）；Disney+ 按美区上架（漫威、星战、皮克斯都是迪士尼自家的）
 * 每个平台当作一个「虚拟站点」：key 以 PREFIX 开头，不在配置的站点列表里；
 * SiteApi.categoryContent 遇到这种 key 直接交给这里，所以片库页、手机平台页不用改请求逻辑。
 * 片子的 vod_id 是「msearch:片名」，点开进播放页按片名全站找片（底部可换其他站）。
 */
public final class Platform {

    public static final String PREFIX = "kcz_platform_";
    public static final String SEARCH = "msearch:";

    private static final String API = "https://api.tmdb.org/3/discover/";
    private static final String IMAGE = "https://image.tmdb.org/t/p/";
    /** TMDB 每页 20 部，最多 500 页 */
    private static final int MAX_PAGE = 500;

    // 排序：用抽象值，剧集 / 电影各自换成 TMDB 的字段（名字里带「热门 / 最新 / 评分」，LibraryPlanner 才认得出来）
    private static final String SORT_HOT = "hot";
    private static final String SORT_NEW = "new";
    private static final String SORT_SCORE = "score";

    // ===== 分类（要定义在平台之前：静态字段按顺序初始化） =====

    /** 一个分类：走剧集还是电影接口 + 固定条件 + 可选的类型 / 地区 */
    private record Category(String id, String name, boolean movie, String query, String[][] genres, String[][] areas) {
    }

    private static final String[][] TV_GENRES = {{"剧情", "18"}, {"犯罪", "80"}, {"悬疑", "9648"}, {"科幻奇幻", "10765"}, {"喜剧", "35"}, {"动作冒险", "10759"}, {"家庭", "10751"}, {"战争政治", "10768"}};
    private static final String[][] MOVIE_GENRES = {{"动作", "28"}, {"惊悚", "53"}, {"喜剧", "35"}, {"爱情", "10749"}, {"科幻", "878"}, {"犯罪", "80"}, {"恐怖", "27"}, {"剧情", "18"}, {"冒险", "12"}, {"家庭", "10751"}};
    private static final String[][] AREAS = {{"美国", "US"}, {"韩国", "KR"}, {"日本", "JP"}, {"英国", "GB"}, {"西班牙", "ES"}, {"法国", "FR"}, {"德国", "DE"}, {"墨西哥", "MX"}, {"印度", "IN"}, {"中国台湾", "TW"}};
    private static final String[][] ANIME_AREAS = {{"日本", "JP"}, {"美国", "US"}, {"韩国", "KR"}};
    private static final String[][] SHOW_AREAS = {{"美国", "US"}, {"韩国", "KR"}, {"英国", "GB"}, {"日本", "JP"}};

    // 剧集去掉动画、纪录片、真人秀、儿童、脱口秀、新闻（动画 / 纪录片 / 综艺各有分类，儿童节目不要）
    private static final Category TV = new Category("tv", "剧集", false, "without_genres=16,99,10764,10762,10767,10763", TV_GENRES, AREAS);
    private static final Category MOVIE = new Category("movie", "电影", true, "without_genres=16,99", MOVIE_GENRES, AREAS);
    private static final Category ANIME = new Category("anime", "动画", false, "with_genres=16", null, ANIME_AREAS);
    /** Disney+ 专用：皮克斯、迪士尼动画大多是电影 */
    private static final Category ANIME_MOVIE = new Category("anime_movie", "动画电影", true, "with_genres=16", null, null);
    private static final Category ANIME_TV = new Category("anime", "动画剧集", false, "with_genres=16", null, null);
    private static final Category DOC = new Category("doc", "纪录片", false, "with_genres=99", null, SHOW_AREAS);
    private static final Category SHOW = new Category("show", "综艺", false, "with_genres=10764|10767", null, SHOW_AREAS);

    // ===== 平台 =====

    public static final Platform NETFLIX = new Platform("netflix", "奈飞", "NETFLIX", 0xFFE50914, "奈飞自制剧集 · 电影 · 动画",
            "with_networks=213",
            // Netflix（美 / 日 / 英）、Netflix International Pictures、Netflix Animation Studios
            "with_companies=178464|185004|198834|145174|171251",
            List.of(TV, MOVIE, ANIME, DOC, SHOW));

    public static final Platform HBO = new Platform("hbo", "HBO", "HBO", 0xFFFFFFFF, "HBO 精品美剧 · 电影 · 纪录片",
            // HBO 频道、HBO Max（两个编号）、Max（2023~2025 年改过名）
            "with_networks=49|3186|8304|6783",
            // HBO Films、HBO Max
            "with_companies=7429|158691",
            List.of(TV, MOVIE, DOC, ANIME, SHOW));

    public static final Platform DISNEY = new Platform("disney", "迪士尼+", "Disney+", 0xFF4FB5FF, "漫威 · 星战 · 皮克斯 · 迪士尼",
            "with_networks=2739",
            // Disney+ 自制电影很少；按美区 Disney+ 上架算（漫威、星战、皮克斯、迪士尼动画都是迪士尼自家的）
            "with_watch_providers=337&watch_region=US",
            List.of(TV, MOVIE, ANIME_MOVIE, ANIME_TV, DOC, SHOW));

    public static final Platform PRIME = new Platform("prime", "Prime Video", "prime video", 0xFF1FA9E1, "亚马逊自制剧集 · 电影",
            "with_networks=1024",
            // Amazon Studios、Amazon MGM Studios
            "with_companies=20580|210099",
            List.of(TV, MOVIE, ANIME, DOC, SHOW));

    public static final Platform APPLE = new Platform("apple", "Apple TV+", "Apple TV+", 0xFFF5F5F7, "苹果自制剧集 · 电影",
            "with_networks=2552",
            // Apple Studios（Apple Original Films）
            "with_companies=194232",
            // 综艺只有个位数，不放
            List.of(TV, MOVIE, ANIME, DOC));

    private static final List<Platform> ALL = List.of(NETFLIX, HBO, DISNEY, PRIME, APPLE);
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    private static final Map<String, String> COVERS = new ConcurrentHashMap<>();

    private final String id;
    private final String name;
    private final String wordmark;
    private final int color;
    private final String slogan;
    private final String tvQuery;
    private final String movieQuery;
    private final List<Category> categories;

    private Platform(String id, String name, String wordmark, int color, String slogan, String tvQuery, String movieQuery, List<Category> categories) {
        this.id = id;
        this.name = name;
        this.wordmark = wordmark;
        this.color = color;
        this.slogan = slogan;
        this.tvQuery = tvQuery;
        this.movieQuery = movieQuery;
        this.categories = categories;
    }

    public static List<Platform> all() {
        return BuildConfig.TMDB_KEY.isEmpty() ? new ArrayList<>() : ALL;
    }

    public static boolean isKey(String key) {
        return key != null && key.startsWith(PREFIX);
    }

    public static Platform find(String key) {
        for (Platform item : ALL) if (item.getKey().equals(key)) return item;
        return null;
    }

    public String getKey() {
        return PREFIX + id;
    }

    public String getName() {
        return name;
    }

    /** 卡片 / 页头上的字标（如 NETFLIX） */
    public String getWordmark() {
        return wordmark;
    }

    public int getColor() {
        return color;
    }

    public String getSlogan() {
        return slogan;
    }

    private Category category(String tid) {
        for (Category item : categories) if (item.id.equals(tid)) return item;
        return categories.get(0);
    }

    /** 平台首页：分类 + 每个分类的筛选条件（排序 / 类型 / 地区 / 年份），片库按筛选自动拆成多行 */
    public Result home() {
        try {
            JSONArray types = new JSONArray();
            JSONObject filters = new JSONObject();
            for (Category item : categories) {
                types.put(new JSONObject().put("type_id", item.id).put("type_name", item.name));
                filters.put(item.id, filters(item));
            }
            Result result = Result.fromJson(new JSONObject().put("class", types).put("filters", filters).toString());
            for (Class type : result.getTypes()) type.setFilters(result.getFilters().get(type.getTypeId()));
            return result;
        } catch (Exception e) {
            return Result.empty();
        }
    }

    private static JSONArray filters(Category item) throws Exception {
        JSONArray array = new JSONArray();
        array.put(filter("by", "排序", SORT_HOT, new String[][]{{"热门", SORT_HOT}, {"最新", SORT_NEW}, {"评分", SORT_SCORE}}, false));
        if (item.genres != null) array.put(filter("class", "类型", "", item.genres, true));
        if (item.areas != null) array.put(filter("area", "地区", "", item.areas, true));
        int year = Calendar.getInstance().get(Calendar.YEAR);
        String[][] years = new String[12][];
        for (int i = 0; i < years.length; i++) years[i] = new String[]{String.valueOf(year - i), String.valueOf(year - i)};
        array.put(filter("year", "年份", "", years, true));
        return array;
    }

    private static JSONObject filter(String key, String name, String init, String[][] values, boolean all) throws Exception {
        JSONArray array = new JSONArray();
        if (all) array.put(new JSONObject().put("n", "全部").put("v", ""));
        for (String[] value : values) array.put(new JSONObject().put("n", value[0]).put("v", value[1]));
        JSONObject object = new JSONObject().put("key", key).put("name", name).put("value", array);
        if (!init.isEmpty()) object.put("init", init);
        return object;
    }

    // ===== 片单 =====

    /** SiteApi.categoryContent 的平台版（后台线程调用） */
    public static Result category(String key, String tid, String page, Map<String, String> extend) throws Exception {
        Platform platform = find(key);
        if (platform == null || BuildConfig.TMDB_KEY.isEmpty()) return Result.empty();
        Category item = platform.category(tid);
        // 一页 = TMDB 两页（40 部）：片库 / 平台页一个分类拆成十几行，行之间去重后 20 部不够撑满一行
        int p = parsePage(page);
        JSONObject first = request(platform.url(item, p * 2 - 1, extend, "zh-CN"));
        JSONArray list = platform.parseList(first, item, p * 2 - 1, extend);
        int tmdbPages = Math.min(first.optInt("total_pages", 1), MAX_PAGE);
        if (p * 2 <= tmdbPages) {
            try {
                JSONArray more = platform.parseList(request(platform.url(item, p * 2, extend, "zh-CN")), item, p * 2, extend);
                for (int i = 0; i < more.length(); i++) list.put(more.get(i));
            } catch (Exception e) {
                e.printStackTrace();
            }
        }
        JSONObject result = new JSONObject().put("list", list).put("page", p).put("pagecount", (tmdbPages + 1) / 2).put("limit", 40).put("total", first.optInt("total_results"));
        return Result.fromJson(result.toString());
    }

    private static JSONObject request(String url) throws Exception {
        String json = OkHttp.string(url);
        if (TextUtils.isEmpty(json)) throw new Exception("TMDB 请求失败");
        return new JSONObject(json);
    }

    private static int parsePage(String page) {
        try {
            return Math.max(1, Integer.parseInt(page));
        } catch (Exception e) {
            return 1;
        }
    }

    private String url(Category item, int page, Map<String, String> extend, String language) {
        String sort = value(extend, "by", SORT_HOT);
        String genre = value(extend, "class", "");
        String area = value(extend, "area", "");
        String year = value(extend, "year", "");
        String date = item.movie ? "primary_release_date" : "first_air_date";
        StringBuilder sb = new StringBuilder(API).append(item.movie ? "movie" : "tv");
        sb.append("?api_key=").append(BuildConfig.TMDB_KEY).append("&language=").append(language).append("&include_adult=false&include_null_first_air_dates=false");
        sb.append("&page=").append(page);
        sb.append('&').append(item.movie ? movieQuery : tvQuery);
        sb.append('&').append(item.query);
        // 还没上映 / 开播的放不了，不要
        sb.append('&').append(date).append(".lte=").append(today());
        if (SORT_NEW.equals(sort)) sb.append("&sort_by=").append(date).append(".desc");
        else if (SORT_SCORE.equals(sort)) sb.append("&sort_by=vote_average.desc&vote_count.gte=").append(item.movie ? 300 : 150);
        else sb.append("&sort_by=popularity.desc");
        if (!genre.isEmpty()) sb.append("&with_genres=").append(genre);
        if (!area.isEmpty()) sb.append("&with_origin_country=").append(area);
        if (!year.isEmpty()) sb.append(item.movie ? "&primary_release_year=" : "&first_air_date_year=").append(year);
        return sb.toString();
    }

    private static String value(Map<String, String> extend, String key, String fallback) {
        String value = extend == null ? null : extend.get(key);
        return TextUtils.isEmpty(value) ? fallback : value;
    }

    private static String today() {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
    }

    /**
     * TMDB 结果 → 片子列表。很多美剧（尤其 Apple TV+，如 Severance）TMDB 没有简体译名、只有繁体，
     * 这时同样条件再取一次繁体（zh-TW），用繁体名转成简体（如「人生切割術」→「人生切割术」）；
     * 繁体也没有的（原文名）在国内站搜不到，不要。
     */
    private JSONArray parseList(JSONObject object, Category category, int page, Map<String, String> extend) throws Exception {
        JSONArray results = object.optJSONArray("results");
        JSONArray list = new JSONArray();
        Map<Integer, JSONObject> traditional = null;
        String nameKey = category.movie ? "title" : "name";
        for (int i = 0; results != null && i < results.length(); i++) {
            JSONObject item = results.optJSONObject(i);
            if (item == null) continue;
            String name = item.optString(nameKey);
            String content = item.optString("overview");
            if (!isChinese(name)) {
                if (traditional == null) traditional = traditional(category, page, extend);
                JSONObject tw = traditional.get(item.optInt("id"));
                if (tw == null || !isChinese(tw.optString(nameKey))) continue;
                name = toSimplified(tw.optString(nameKey));
                if (TextUtils.isEmpty(content) || !isChinese(content)) content = toSimplified(tw.optString("overview"));
            }
            String poster = item.optString("poster_path");
            // 没海报的多是冷门片
            if (TextUtils.isEmpty(poster) || "null".equals(poster)) continue;
            String backdrop = item.optString("backdrop_path");
            String date = item.optString(category.movie ? "release_date" : "first_air_date");
            double score = item.optDouble("vote_average", 0);
            int votes = item.optInt("vote_count", 0);
            JSONObject vod = new JSONObject();
            vod.put("vod_id", SEARCH + name);
            vod.put("vod_name", name);
            vod.put("vod_pic", IMAGE + "w342" + poster);
            // 用 original 前缀：Backdrop.sized 能换成卡片 / 大图区各自要的尺寸
            if (!TextUtils.isEmpty(backdrop) && !"null".equals(backdrop)) vod.put("vod_backdrop", IMAGE + "original" + backdrop);
            if (date.length() >= 4) vod.put("vod_year", date.substring(0, 4));
            if (votes >= 20 && score > 0) vod.put("vod_remarks", String.format(Locale.US, "%.1f分", score));
            vod.put("vod_content", content);
            vod.put("type_name", category.movie ? "电影" : "剧集");
            list.put(vod);
        }
        return list;
    }

    /** 同一页的繁体结果，按 TMDB id 索引；取不到返回空表（不影响简体结果） */
    private Map<Integer, JSONObject> traditional(Category category, int page, Map<String, String> extend) {
        Map<Integer, JSONObject> map = new HashMap<>();
        try {
            JSONArray results = request(url(category, page, extend, "zh-TW")).optJSONArray("results");
            for (int i = 0; results != null && i < results.length(); i++) {
                JSONObject item = results.optJSONObject(i);
                if (item != null) map.put(item.optInt("id"), item);
            }
        } catch (Exception e) {
            e.printStackTrace();
        }
        return map;
    }

    private static Object sConverter;

    /** 繁体转简体：用系统 ICU（Android 10 起才有）；更老的系统原样返回繁体 */
    private static synchronized String toSimplified(String text) {
        if (TextUtils.isEmpty(text) || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return text;
        try {
            if (sConverter == null) sConverter = android.icu.text.Transliterator.getInstance("Hant-Hans");
            return ((android.icu.text.Transliterator) sConverter).transliterate(text);
        } catch (Throwable e) {
            return text;
        }
    }

    /** 有汉字、没有假名 / 韩文（日韩原文名 TMDB 没翻译时会原样返回） */
    static boolean isChinese(String text) {
        if (TextUtils.isEmpty(text)) return false;
        boolean han = false;
        for (int i = 0; i < text.length(); ) {
            int c = text.codePointAt(i);
            Character.UnicodeScript script = Character.UnicodeScript.of(c);
            if (script == Character.UnicodeScript.HIRAGANA || script == Character.UnicodeScript.KATAKANA || script == Character.UnicodeScript.HANGUL) return false;
            if (script == Character.UnicodeScript.HAN) han = true;
            i += Character.charCount(c);
        }
        return han;
    }

    // ===== 卡片封面 =====

    /** 平台卡片的背景：该平台当前最热剧集的剧照（original 地址，调用方自己 Backdrop.sized）；结果在主线程回调，可能为空 */
    public void cover(Consumer<String> callback) {
        String cached = COVERS.get(id);
        if (cached != null) {
            callback.accept(cached);
            return;
        }
        if (BuildConfig.TMDB_KEY.isEmpty()) {
            callback.accept("");
            return;
        }
        EXECUTOR.submit(() -> {
            String url = "";
            try {
                JSONArray list = parseList(request(url(TV, 1, null, "zh-CN")), TV, 1, null);
                for (int i = 0; i < list.length() && url.isEmpty(); i++) url = list.getJSONObject(i).optString("vod_backdrop");
                if (!url.isEmpty()) COVERS.put(id, url);
            } catch (Exception e) {
                e.printStackTrace();
            }
            String finalUrl = url;
            App.post(() -> callback.accept(finalUrl));
        });
    }
}
