/**
 * 内置默认音源脚本（支持 酷我/网易云/QQ 聚合直链解析）。
 * 当用户未配置外部自定义脚本时，作为内置开箱即用的音源提供播放与下载。
 */

export const DEFAULT_LX_SOURCE_SCRIPT = `/*!
 * @name 内置聚合音源
 * @description QY Player 预装的开箱即用聚合解析音源，支持多平台高保真直链
 * @version 1.0.3
 * @author QY Player Team
 * @homepage https://github.com/wenfer/qy-player
 */

var REQUEST_TIMEOUT = 12000;

var KUWO_QUALITY_MAP = {
  '128k': '128kmp3',
  '320k': '320kmp3',
  'flac': '2000kflac',
  'flac24bit': '2000kflac',
};

var KUWO_FALLBACKS = {
  '2000kflac': ['320kmp3', '128kmp3'],
  '320kmp3': ['128kmp3'],
  '128kmp3': [],
};

var GD_BR_MAP = {
  '128k': 128,
  '320k': 320,
  'flac': 740,
  'flac24bit': 999,
};

var MUSIC_QUALITY = {
  wy: ['128k', '320k', 'flac', 'flac24bit'],
  kw: ['128k', '320k', 'flac', 'flac24bit'],
  tx: ['128k', '320k', 'flac', 'flac24bit'],
  kg: ['128k', '320k', 'flac', 'flac24bit'],
  mg: ['128k', '320k', 'flac', 'flac24bit'],
};

var EVENT_NAMES = globalThis.lx.EVENT_NAMES;
var request = globalThis.lx.request;
var on = globalThis.lx.on;
var send = globalThis.lx.send;

var httpFetch = function (url, options) {
  options = options || { method: 'GET' };
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () {
      reject(new Error('请求超时'));
    }, REQUEST_TIMEOUT);
    request(url, options, function (err, resp) {
      clearTimeout(timer);
      if (err) return reject(err);
      resolve(resp);
    });
  });
};

/** 酷我官方移动端音频直链接口（支持 128k/320k/无损 FLAC） */
async function getKuwoUrlByRid(rid, quality) {
  var cleanRid = String(rid).replace(/^MUSIC_/, '').trim();
  if (!cleanRid) return null;
  var targetBr = KUWO_QUALITY_MAP[quality] || '320kmp3';
  var brsToTry = [targetBr].concat(KUWO_FALLBACKS[targetBr] || []);

  for (var i = 0; i < brsToTry.length; i++) {
    var br = brsToTry[i];
    var apiUrl = 'http://mobi.kuwo.cn/mobi.s?user=0&android_id=0&f=web&source=kwplayer_ar_5.1.0.0_B_jiakong_vh.apk&type=convert_url_with_sign&rid=' + cleanRid + '&br=' + br;
    try {
      var resp = await httpFetch(apiUrl, { method: 'GET' });
      var body = resp.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch (_) { /* ignore */ }
      }
      if (body && body.data && body.data.url && body.data.url.startsWith('http')) {
        return body.data.url;
      }
    } catch (_) { /* ignore */ }
  }
  return null;
}

/** 跨平台曲目匹配（通过歌名 + 歌手在全库高保真索引中检索） */
async function matchKuwoBySearch(name, singer, quality) {
  var keyword = [name, singer].filter(Boolean).join(' ').trim();
  if (!keyword) return null;

  var searchUrl = 'http://search.kuwo.cn/r.s?client=kt&all=' + encodeURIComponent(keyword) + '&pn=0&rn=6&vipver=1&ft=music&encoding=utf8&rformat=json&mobi=1';
  try {
    var resp = await httpFetch(searchUrl, { method: 'GET' });
    var body = resp.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (_) { /* ignore */ }
    }
    if (body && Array.isArray(body.abslist) && body.abslist.length > 0) {
      var best = body.abslist[0];
      if (singer) {
        var sLower = singer.toLowerCase();
        var found = body.abslist.find(function (it) {
          return it.ARTIST && it.ARTIST.toLowerCase().includes(sLower);
        });
        if (found) best = found;
      }
      if (best && best.MUSICRID) {
        return await getKuwoUrlByRid(best.MUSICRID, quality);
      }
    }
  } catch (_) { /* ignore */ }
  return null;
}

/** 网易云官方/GDStudio 公开接口 */
async function getNetEaseGDUrl(trackId, quality) {
  var br = GD_BR_MAP[quality] || 320;
  var apiUrl = 'https://music-api.gdstudio.xyz/api.php?types=url&source=netease&id=' + trackId + '&br=' + br;
  try {
    var resp = await httpFetch(apiUrl, { method: 'GET' });
    var body = resp.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (_) { /* ignore */ }
    }
    if (body && body.url && body.url.startsWith('http')) {
      return body.url;
    }
  } catch (_) { /* ignore */ }
  return null;
}

var handleGetMusicUrl = async function (source, musicInfo, quality) {
  var trackId = musicInfo.id || musicInfo.songmid || musicInfo.hash;
  var name = musicInfo.name || musicInfo.title || '';
  var singer = musicInfo.singer || musicInfo.artist || '';

  // 1. 如果源是 kw（酷我）
  if (source === 'kw') {
    if (trackId) {
      var kwUrl = await getKuwoUrlByRid(trackId, quality);
      if (kwUrl) return kwUrl;
    }
    var matchedKw = await matchKuwoBySearch(name, singer, quality);
    if (matchedKw) return matchedKw;
  }

  // 2. 如果源是 wy（网易云）
  if (source === 'wy') {
    if (trackId && String(trackId).match(/^\\d+$/)) {
      var gdUrl = await getNetEaseGDUrl(trackId, quality);
      if (gdUrl) return gdUrl;
    }
    var matchedWy = await matchKuwoBySearch(name, singer, quality);
    if (matchedWy) return matchedWy;
  }

  // 3. 如果源是 tx（QQ音乐）或其他平台
  var matchedOther = await matchKuwoBySearch(name, singer, quality);
  if (matchedOther) return matchedOther;

  // 4. 兜底尝试网易云公开版本
  if (name) {
    try {
      var gdSearchUrl = 'https://music-api.gdstudio.xyz/api.php?types=search&source=netease&name=' + encodeURIComponent([name, singer].filter(Boolean).join(' ')) + '&count=3';
      var gResp = await httpFetch(gdSearchUrl, { method: 'GET' });
      var gBody = gResp.body;
      if (typeof gBody === 'string') {
        try { gBody = JSON.parse(gBody); } catch (_) { /* ignore */ }
      }
      if (Array.isArray(gBody) && gBody.length > 0 && gBody[0].id) {
        var gUrl = await getNetEaseGDUrl(gBody[0].id, quality);
        if (gUrl) return gUrl;
      }
    } catch (_) { /* ignore */ }
  }

  throw new Error('未找到匹配的在线曲目');
};

on(EVENT_NAMES.request, async function (event) {
  if (event.action === 'musicUrl') {
    return await handleGetMusicUrl(event.source, event.info.musicInfo, event.info.type);
  }
  throw new Error('不支持的 action: ' + event.action);
});

var musicSources = {};
Object.keys(MUSIC_QUALITY).forEach(function (key) {
  musicSources[key] = {
    name: key,
    type: 'music',
    actions: ['musicUrl'],
    qualitys: MUSIC_QUALITY[key],
  };
});

send(EVENT_NAMES.inited, {
  status: true,
  sources: musicSources,
});
`;
