package io.github.gregorygittools.recordmusic;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Плейлист по ссылке («Поделиться» в YouTube Music или Spotify): список песен одним чтением страницы плейлиста,
 * без входа в аккаунт — поэтому плейлист должен быть открыт по ссылке (не «Личный»).
 * → { name, link, tracks: [{ title, artist, duration (мс) }] }
 */
final class Links {
    private Links() { }

    private static final Pattern URL_IN = Pattern.compile("https?://\\S+");
    private static final Pattern SPOTIFY = Pattern.compile("open\\.spotify\\.com/(?:intl-[a-z]+/)?(playlist|album)/([A-Za-z0-9]+)");
    private static final Pattern YT_LIST = Pattern.compile("(?:youtube\\.com|youtu\\.be)/.*[?&]list=([A-Za-z0-9_-]+)");
    private static final int PAGES = 60; // YouTube отдаёт по 100 песен — до 6000

    /** ссылка из текста «Поделиться» (там бывает и название перед ней) */
    static String find(String text) {
        if (text == null) return null;
        Matcher m = URL_IN.matcher(text);
        while (m.find()) {
            String u = m.group();
            if (SPOTIFY.matcher(u).find() || YT_LIST.matcher(u).find()) return u;
        }
        return null;
    }

    static JSONObject read(String link) throws Exception {
        Matcher s = SPOTIFY.matcher(link);
        if (s.find()) return spotify(s.group(1), s.group(2)).put("link", link);
        Matcher y = YT_LIST.matcher(link);
        if (y.find()) return youtube(y.group(1)).put("link", link);
        throw new Exception("это не ссылка на плейлист YouTube Music или Spotify");
    }

    // ---- Spotify: страница для встраивания плейлиста — в ней список песен ----
    private static JSONObject spotify(String kind, String id) throws Exception {
        String html = get("https://open.spotify.com/embed/" + kind + "/" + id);
        String data = between(html, "<script id=\"__NEXT_DATA__\" type=\"application/json\">", "</script>");
        if (data == null) throw new Exception("плейлист не открылся — он открыт по ссылке?");
        JSONObject e = new JSONObject(data).getJSONObject("props").getJSONObject("pageProps").getJSONObject("state")
                .getJSONObject("data").getJSONObject("entity");
        JSONArray list = e.optJSONArray("trackList"), out = new JSONArray();
        for (int i = 0; list != null && i < list.length(); i++) {
            JSONObject t = list.getJSONObject(i);
            if (!t.optString("title").isEmpty())
                out.put(new JSONObject().put("title", t.optString("title")).put("artist", t.optString("subtitle")).put("duration", t.optLong("duration")));
        }
        return new JSONObject().put("name", e.optString("name", "Spotify")).put("tracks", out);
    }

    // ---- YouTube Music: плейлист — тот же, что на YouTube; первые 100 в странице, дальше — продолжения ----
    private static JSONObject youtube(String id) throws Exception {
        if (id.startsWith("RD") || id.equals("LM")) throw new Exception("микс и «Понравилось» не открываются по ссылке — сохраните их плейлистом");
        String html = get("https://www.youtube.com/playlist?list=" + id + "&hl=en");
        String data = between(html, "var ytInitialData = ", ";</script>");
        if (data == null) throw new Exception("плейлист не открылся — он открыт по ссылке?");
        String key = between(html, "\"INNERTUBE_API_KEY\":\"", "\"");
        String ver = between(html, "\"INNERTUBE_CLIENT_VERSION\":\"", "\"");
        JSONObject d = new JSONObject(data);
        String name = "YouTube Music";
        List<Object> meta = new ArrayList<>();
        walk(d, "playlistMetadataRenderer", meta);
        if (!meta.isEmpty()) name = ((JSONObject) meta.get(0)).optString("title", name);
        JSONArray out = new JSONArray();
        String next = songs(d, out);
        for (int p = 0; next != null && key != null && ver != null && p < PAGES; p++) {
            JSONObject body = new JSONObject().put("continuation", next)
                    .put("context", new JSONObject().put("client", new JSONObject().put("clientName", "WEB").put("clientVersion", ver).put("hl", "en")));
            next = songs(new JSONObject(post("https://www.youtube.com/youtubei/v1/browse?prettyPrint=false&key=" + key, body.toString())), out);
        }
        if (out.length() == 0) throw new Exception("в плейлисте нет песен — он открыт по ссылке?");
        return new JSONObject().put("name", name).put("tracks", out);
    }

    /** песни из ответа YouTube → out; → метка продолжения или null */
    private static String songs(JSONObject d, JSONArray out) throws Exception {
        List<Object> items = new ArrayList<>();
        walk(d, "lockupViewModel", items);
        for (Object o : items) {
            JSONObject m = path((JSONObject) o, "metadata", "lockupMetadataViewModel");
            if (m == null) continue;
            String title = str(path(m, "title"), "content");
            JSONArray rows = path(m, "metadata", "contentMetadataViewModel") == null ? null
                    : path(m, "metadata", "contentMetadataViewModel").optJSONArray("metadataRows");
            String channel = "";
            if (rows != null && rows.length() > 0) {
                JSONArray parts = rows.getJSONObject(0).optJSONArray("metadataParts");
                if (parts != null && parts.length() > 0) channel = str(parts.getJSONObject(0).optJSONObject("text"), "content");
            }
            List<Object> badges = new ArrayList<>();
            walk((JSONObject) o, "thumbnailBadgeViewModel", badges);
            long ms = badges.isEmpty() ? 0 : clock(((JSONObject) badges.get(0)).optString("text"));
            add(out, title, channel, ms);
        }
        List<Object> old = new ArrayList<>();
        walk(d, "playlistVideoRenderer", old); // прежний вид страницы
        for (Object o : old) {
            JSONObject v = (JSONObject) o;
            add(out, runs(v.optJSONObject("title")), runs(v.optJSONObject("shortBylineText")), v.optLong("lengthSeconds") * 1000);
        }
        List<Object> cont = new ArrayList<>();
        walk(d, "continuationCommand", cont);
        return cont.isEmpty() ? null : ((JSONObject) cont.get(cont.size() - 1)).optString("token", null);
    }

    // название видео «Песня (Official Video) - Исполнитель» — исполнитель там, где канал
    private static void add(JSONArray out, String title, String channel, long ms) throws Exception {
        if (title == null || title.isEmpty()) return;
        String ch = channel.replaceAll("\\s*-\\s*Topic$", "").replaceAll("VEVO$", "").trim();
        String t = title;
        String[] ab = title.split("\\s+[-–—]\\s+", 2);
        if (ab.length == 2 && !ch.isEmpty()) {
            String c = ch.toLowerCase();
            if (ab[1].toLowerCase().contains(c)) t = ab[0];
            else if (ab[0].toLowerCase().contains(c)) t = ab[1];
        }
        out.put(new JSONObject().put("title", t).put("artist", ch).put("duration", ms));
    }

    private static long clock(String s) {
        long sec = 0;
        for (String p : s.trim().split(":")) { try { sec = sec * 60 + Long.parseLong(p.trim()); } catch (NumberFormatException e) { return 0; } }
        return sec * 1000;
    }

    private static String runs(JSONObject o) {
        if (o == null) return "";
        JSONArray r = o.optJSONArray("runs");
        return r != null && r.length() > 0 ? r.optJSONObject(0).optString("text") : o.optString("simpleText");
    }

    private static String str(JSONObject o, String k) { return o == null ? "" : o.optString(k); }

    private static JSONObject path(JSONObject o, String... keys) {
        for (String k : keys) { if (o == null) return null; o = o.optJSONObject(k); }
        return o;
    }

    /** все значения key в дереве (внутрь найденного не заходит) */
    private static void walk(Object o, String key, List<Object> out) {
        if (o instanceof JSONObject) {
            JSONObject j = (JSONObject) o;
            java.util.Iterator<String> it = j.keys();
            while (it.hasNext()) {
                String k = it.next();
                Object v = j.opt(k);
                if (k.equals(key)) out.add(v); else walk(v, key, out);
            }
        } else if (o instanceof JSONArray) {
            JSONArray a = (JSONArray) o;
            for (int i = 0; i < a.length(); i++) walk(a.opt(i), key, out);
        }
    }

    private static String between(String s, String a, String b) {
        int i = s.indexOf(a);
        if (i < 0) return null;
        int j = s.indexOf(b, i + a.length());
        return j < 0 ? null : s.substring(i + a.length(), j);
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36");
        c.setRequestProperty("Accept-Language", "en");
        c.setRequestProperty("Cookie", "SOCS=CAI; CONSENT=YES+1"); // без страницы согласия в Европе
        return c;
    }

    private static String get(String url) throws Exception { return body(open(url)); }

    private static String post(String url, String json) throws Exception {
        HttpURLConnection c = open(url);
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json");
        try (OutputStream o = c.getOutputStream()) { o.write(json.getBytes(StandardCharsets.UTF_8)); }
        return body(c);
    }

    private static String body(HttpURLConnection c) throws Exception {
        int code = c.getResponseCode();
        if (code >= 400) throw new Exception("плейлист не открылся (" + code + ") — он открыт по ссылке?");
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        try (InputStream in = c.getInputStream()) {
            byte[] buf = new byte[65536];
            for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
        }
        return b.toString("UTF-8");
    }
}
