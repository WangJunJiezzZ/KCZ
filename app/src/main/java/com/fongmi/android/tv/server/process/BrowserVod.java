package com.fongmi.android.tv.server.process;

import android.os.SystemClock;

import com.fongmi.android.tv.api.SiteApi;
import com.fongmi.android.tv.api.config.VodConfig;
import com.fongmi.android.tv.bean.Class;
import com.fongmi.android.tv.bean.Episode;
import com.fongmi.android.tv.bean.Filter;
import com.fongmi.android.tv.bean.Flag;
import com.fongmi.android.tv.bean.Result;
import com.fongmi.android.tv.bean.Site;
import com.fongmi.android.tv.bean.Vod;
import com.fongmi.android.tv.player.extractor.Source;
import com.fongmi.android.tv.server.impl.Process;
import com.google.common.net.InetAddresses;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import java.net.InetAddress;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;

import fi.iki.elonen.NanoHTTPD;
import fi.iki.elonen.NanoHTTPD.IHTTPSession;
import fi.iki.elonen.NanoHTTPD.Response;
import fi.iki.elonen.NanoHTTPD.Response.Status;
import okhttp3.HttpUrl;

public final class BrowserVod implements Process {

    private static final long EPISODE_LIFETIME_MS = 20 * 60_000L;
    private static final int MAX_EPISODES = 4096;
    private final Map<String, EpisodeSelection> episodes = new LinkedHashMap<>();
    private final Map<String, Result> homes = new LinkedHashMap<>();

    private record EpisodeSelection(int config, String site, String flag, String url, long until) {
    }

    @Override
    public boolean isRequest(IHTTPSession session, String url) {
        return url.equals("/browser-vod");
    }

    @Override
    public Response doResponse(IHTTPSession session, String url, Map<String, String> files) {
        if ((!"127.0.0.1".equals(session.getRemoteIpAddress()) && !"::1".equals(session.getRemoteIpAddress())) ||
                session.getHeaders().containsKey("origin") || session.getHeaders().containsKey("sec-fetch-site")) {
            return error(Status.FORBIDDEN, "原片源接口仅接受本机连接。");
        }
        if (session.getMethod() != NanoHTTPD.Method.GET) return error(Status.METHOD_NOT_ALLOWED, "请求方式不受支持。");
        Map<String, String> params = session.getParms();
        try {
            return browse(params);
        } catch (IllegalArgumentException | IndexOutOfBoundsException e) {
            return error(Status.BAD_REQUEST, "请求的站点、影片或剧集无效。");
        } catch (Exception e) {
            return error(Status.INTERNAL_ERROR, "这个站点暂时没有返回有效数据。可以重试或换站。");
        }
    }

    private Response browse(Map<String, String> params) throws Exception {
        var config = VodConfig.get();
        String operation = params.getOrDefault("op", "catalog");
        if (operation.equals("sites")) return json(Status.OK, sites(config));
        if (!Integer.toString(VodConfig.getCid()).equals(params.get("cid"))) {
            return error(Status.BAD_REQUEST, "App 点播配置已切换，请在网页「片源」中重新连接。");
        }
        Site site = config.getSite(required(params, "site"));
        if (!available(site)) return error(Status.NOT_FOUND, "当前配置没有这个点播站。");
        String page = params.getOrDefault("pg", "1");
        return switch (operation) {
            case "catalog" -> json(Status.OK, catalog(home(site)));
            case "category" -> json(Status.OK, catalog(category(site, required(params, "t"), page)));
            case "search" -> site.isSearchable()
                    ? json(Status.OK, catalog(SiteApi.searchContent(site, required(params, "wd"), false, page)))
                    : error(Status.BAD_REQUEST, "这个站点只提供片库浏览。请选择分类或换站搜索。");
            case "detail" -> detail(site, required(params, "ids"), Integer.parseInt(params.get("cid")));
            case "play" -> playback(site, params);
            default -> error(Status.BAD_REQUEST, "操作无效。");
        };
    }

    private JsonObject sites(VodConfig config) {
        JsonObject result = new JsonObject();
        JsonArray sites = new JsonArray();
        result.addProperty("configId", VodConfig.getCid());
        result.addProperty("home", config.getHome().getKey());
        for (Site site : config.getSites()) {
            if (!available(site)) continue;
            JsonObject item = new JsonObject();
            item.addProperty("key", site.getKey());
            item.addProperty("name", site.getName());
            sites.add(item);
        }
        result.add("sites", sites);
        return result;
    }

    private static boolean available(Site site) {
        return !site.getKey().isEmpty() && !site.isHide() && !site.isIndex() && site.getType() >= 0 && site.getType() <= 4;
    }

    private Result home(Site site) throws Exception {
        int config = VodConfig.getCid();
        Result result = SiteApi.homeContent(site);
        synchronized (homes) {
            homes.put(config + ":" + site.getKey(), result);
            while (homes.size() > 24) homes.remove(homes.keySet().iterator().next());
        }
        return result;
    }

    private Result category(Site site, String type, String page) throws Exception {
        Result home;
        synchronized (homes) {
            home = homes.get(VodConfig.getCid() + ":" + site.getKey());
        }
        if (home == null) home = home(site);
        HashMap<String, String> defaults = new HashMap<>();
        for (Filter filter : home.getFilters().getOrDefault(type, List.of())) {
            if (!filter.getInit().isEmpty()) defaults.put(filter.getKey(), filter.getInit());
        }
        return SiteApi.categoryContent(site.getKey(), type, page, !defaults.isEmpty(), defaults);
    }

    private JsonObject catalog(Result source) {
        JsonObject result = new JsonObject();
        JsonArray categories = new JsonArray();
        for (Class type : source.getTypes()) {
            JsonObject item = new JsonObject();
            item.addProperty("type_id", type.getTypeId());
            item.addProperty("type_name", type.getTypeName());
            categories.add(item);
        }
        JsonArray videos = new JsonArray();
        for (Vod vod : source.getList()) {
            if (vod.isAction() || vod.isFolder() || vod.getId().isEmpty()) continue;
            videos.add(video(vod));
        }
        result.add("class", categories);
        result.add("list", videos);
        result.addProperty("pagecount", source.getPageCount());
        return result;
    }

    private static JsonObject video(Vod vod) {
        JsonObject item = new JsonObject();
        item.addProperty("vod_id", vod.getId());
        item.addProperty("vod_name", vod.getName());
        item.addProperty("vod_pic", vod.getPic());
        item.addProperty("vod_backdrop", vod.getBackdrop());
        item.addProperty("vod_remarks", vod.getRemarks());
        item.addProperty("vod_year", vod.getYear());
        item.addProperty("vod_area", vod.getArea());
        item.addProperty("type_name", vod.getTypeName());
        return item;
    }

    private Response detail(Site site, String id, int config) throws Exception {
        Result result = SiteApi.detailContent(site.getKey(), id);
        Vod match = result.getList().stream().filter(vod -> id.equals(vod.getId())).findFirst().orElse(null);
        if (match == null) {
            return error(Status.NOT_FOUND, "站点返回的详情与所选影片对不上。请换一个站点查找。");
        }
        if (match != result.getVod()) Source.get().parse(match.setFlags());
        JsonObject item = video(match);
        item.addProperty("vod_content", match.getContent());
        item.add("browser_lines", lines(site, config, match.getFlags()));
        JsonArray videos = new JsonArray();
        videos.add(item);
        JsonObject data = new JsonObject();
        data.add("list", videos);
        return json(Status.OK, data);
    }

    private synchronized JsonArray lines(Site site, int config, List<Flag> flags) {
        long now = SystemClock.elapsedRealtime();
        episodes.values().removeIf(entry -> entry.until() < now);
        JsonArray lines = new JsonArray();
        for (Flag flag : flags) {
            JsonObject item = new JsonObject();
            JsonArray list = new JsonArray();
            item.addProperty("name", flag.getFlag());
            for (Episode episode : flag.getEpisodes()) {
                if (episode.getUrl().isEmpty()) continue;
                String token = UUID.randomUUID().toString();
                episodes.put(token, new EpisodeSelection(config, site.getKey(), flag.getFlag(), episode.getUrl(), now + EPISODE_LIFETIME_MS));
                JsonObject entry = new JsonObject();
                entry.addProperty("name", episode.getName());
                entry.addProperty("token", token);
                list.add(entry);
            }
            item.add("episodes", list);
            lines.add(item);
        }
        while (episodes.size() > MAX_EPISODES) episodes.remove(episodes.keySet().iterator().next());
        return lines;
    }

    private Response playback(Site site, Map<String, String> params) throws Exception {
        String token = required(params, "token");
        EpisodeSelection selected;
        synchronized (this) {
            selected = episodes.get(token);
        }
        if (selected == null || selected.until() < SystemClock.elapsedRealtime()
                || selected.config() != VodConfig.getCid() || !site.getKey().equals(selected.site())) {
            return error(Status.NOT_FOUND, "选集已过期，请重新打开影片详情后选集。");
        }
        Result resolved = SiteApi.browserPlayerContent(site.getKey(), selected.flag(), selected.url());
        HttpUrl stream = HttpUrl.parse(resolved.getUrl().v());
        if (stream == null || !isBrowserAddress(stream) || resolved.needParse() || resolved.getDrm() != null || !resolved.getPlayUrl().isEmpty()) {
            return error(Status.BAD_REQUEST, "这条线路需要 App 解析，请尝试其他线路。");
        }
        JsonObject item = new JsonObject();
        item.addProperty("url", stream.toString());
        String format = Objects.toString(resolved.getFormat(), "").toLowerCase(Locale.ROOT);
        item.addProperty("hls", format.contains("mpegurl") || format.equals("hls") || format.equals("m3u8"));
        return json(Status.OK, item);
    }

    private static boolean isBrowserAddress(HttpUrl url) {
        if (!url.username().isEmpty() || !url.password().isEmpty()) return false;
        String host = url.host();
        if (host.equals("localhost") || host.endsWith(".localhost") || host.endsWith(".local")) return false;
        if (!InetAddresses.isInetAddress(host)) return true;
        InetAddress address = InetAddresses.forString(host);
        return !address.isAnyLocalAddress() && !address.isLoopbackAddress() && !address.isLinkLocalAddress()
                && !address.isSiteLocalAddress() && !address.isMulticastAddress();
    }

    private static String required(Map<String, String> params, String key) {
        String value = params.get(key);
        if (value == null || value.isBlank() || value.length() > 8192) throw new IllegalArgumentException();
        return value;
    }

    private static Response json(Status status, JsonObject value) {
        Response response = NanoHTTPD.newFixedLengthResponse(status, "application/json; charset=utf-8", value.toString());
        response.addHeader("Cache-Control", "no-store");
        return response;
    }

    private static Response error(Status status, String message) {
        JsonObject value = new JsonObject();
        value.addProperty("message", message);
        return json(status, value);
    }
}
