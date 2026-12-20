/* ============================================================
   WeatherCapability — 天气能力的纯函数口径（严格移植自 CorosLink 0.2.0）
   ------------------------------------------------------------
   来源（MIT，许可见 tmp/clink-src-0.2.0-clink.12/desktop/LICENSE）：
     · tmp/clink-src-0.2.0-clink.12/desktop/watchface/engine/weatherAssets.ts
       - WEATHER_ASSET_COUNTS（L39-41）
       - getWeatherCapability（L80-105）
       - weatherTemperatureGeometry（L73-78）
       - buildWeatherOverrides（L107-167）
       - weatherPreviewUrl（L169-171）
     · tmp/clink-src-0.2.0-clink.12/desktop/watchface/engine/watchfaceStudio.ts
       - COROS_CONFIG_DELETE_VALUE（L44）
       - parseConfigPos（L398-404）
   口径（V2-11 核对）：
     1. 天气能力只看 `weather_icon_pos` + `weather_icon_dir`；缺温度数字配对层不影响能力判定。
     2. `buildWeatherOverrides` 在 enabled=false 时写删除哨兵（不是留空），
        temperatureEnabled=false 时同样删除温度键；AODconfig 只在本来就有天气键/
        enabled 时覆写（不额外造 a/weather 目录）。
     3. `weatherPreviewUrl` 按 sample.night 取夜间集、否则日间集；frame 索引 = sample.condition ?? 0；
        自定义 assets 优先，没有时返回调用方给的兜底（本仓库未拷贝 SIMPLE 默认图）。
   ============================================================ */

export const COROS_CONFIG_DELETE_VALUE = "__COROSLINK_DELETE_CONFIG_KEY__";

export const WEATHER_ASSET_COUNTS = Object.freeze({
  day: 41, night: 41, digits: 10, symbols: 2, units: 2,
});

export const WEATHER_OUTPUT_FOLDERS = Object.freeze({
  day: "weather", night: "weather2", digits: "cl_weather_temp",
  symbols: "cl_weather_symbols", units: "cl_weather_units",
});

export function parseConfigPos(value) {
  const match = String(value ?? "").match(/^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}$/);
  return match ? { x: Number(match[1]), y: Number(match[2]) } : null;
}

/** 与 CorosLink `getWeatherCapability` 同口径；width 传预览分辨率宽（390/416/466…）。 */
export function getWeatherCapability({ width = 416, config = {} } = {}) {
  const w = Number(width);
  if (!(w > 0)) return null;
  const scale = w / 416;
  const parsed = parseConfigPos(config?.weather_icon_pos);
  const sprite = Math.max(1, Math.round(89 * w / 800));
  return {
    active: Boolean(parsed && config?.weather_icon_dir),
    defaultPos: parsed || { x: Math.round(187 * scale), y: Math.round(57 * scale) },
    size: { width: sprite, height: sprite },
  };
}

export function weatherTemperatureGeometry(width, style) {
  const w = Number(width) || 416;
  const scale = w / 800 * (Number(style?.scale) || 1);
  return {
    x: Math.max(0, Math.min(w - 138 * scale, (Number(style?.x) || 0) + 10 * scale)),
    y: Math.max(0, (Number(style?.y) || 0) - 89 * scale),
    scale,
  };
}

/** 与 CorosLink `buildWeatherOverrides` 同口径；resolutions 每项 {width,directory,config,aodConfig}。 */
export function buildWeatherOverrides({ resolutions = [], style = {} } = {}) {
  const list = Array.isArray(resolutions) ? resolutions.filter((r) => r && Number(r.width) > 0) : [];
  if (!list.length) return [];
  const base = list[0];
  const styleX = Number(style.x) || 0;
  const styleY = Number(style.y) || 0;
  const enabled = style.enabled === true;
  return list.flatMap((resolution) => {
    const scale = resolution.width / base.width;
    const values = enabled
      ? {
          weather_icon_pos: `{${Math.round(styleX * scale)},${Math.round(styleY * scale)}}`,
          weather_icon_dir: "weather",
          weather_dark_icon_dir: "weather2",
        }
      : {
          weather_icon_pos: COROS_CONFIG_DELETE_VALUE,
          weather_icon_dir: COROS_CONFIG_DELETE_VALUE,
          weather_dark_icon_dir: COROS_CONFIG_DELETE_VALUE,
        };
    const temperature = weatherTemperatureGeometry(resolution.width, {
      ...style, x: styleX * scale, y: styleY * scale,
    });
    const temperatureValues = enabled && style.temperatureEnabled !== false
      ? {
          weather_temp_rect: `{${Math.round(temperature.x)},${Math.round(temperature.y)},${Math.round(temperature.x + 84 * temperature.scale)},${Math.round(temperature.y + 95 * temperature.scale)},left|vcenter}`,
          weather_temp_font: "cl_weather_temp",
          weather_negasign_icon: "cl_weather_symbols\\00.png",
          weather_dgree_icon: "cl_weather_symbols\\01.png",
          weather_temp_max_min_dgree_icon: "cl_weather_units",
        }
      : Object.fromEntries(
          ["weather_temp_rect", "weather_temp_font", "weather_negasign_icon", "weather_dgree_icon", "weather_temp_max_min_dgree_icon"]
            .map((key) => [key, COROS_CONFIG_DELETE_VALUE]),
        );
    Object.assign(values, temperatureValues);
    const config = resolution.config || {};
    const aodConfig = resolution.aodConfig || {};
    const hasWeatherKeys = (cfg) => Object.prototype.hasOwnProperty.call(cfg, "weather_icon_pos")
      || Object.prototype.hasOwnProperty.call(cfg, "weather_icon_dir");
    const overrides = [];
    if (enabled || hasWeatherKeys(config) || config.weather_temp_rect) {
      overrides.push({ path: `${resolution.directory}/config.txt`, values });
    }
    if (Object.keys(aodConfig).length > 0
      && (enabled || hasWeatherKeys(aodConfig) || Boolean(aodConfig.weather_temp_rect))) {
      overrides.push({ path: `${resolution.directory}/AODconfig.txt`, values });
    }
    return overrides;
  });
}

export function weatherAssetUrl(set, index, style, fallback = "") {
  const custom = style?.assets?.[set]?.[String(index)];
  return custom || fallback || "";
}

/** 与 CorosLink `weatherPreviewUrl` 同口径；第 4 参兜底本仓库未打包的 SIMPLE 资源。 */
export function weatherPreviewUrl(_width, style, sample, fallback = "") {
  const set = sample?.night ? "night" : "day";
  const index = Number(sample?.condition ?? 0);
  return weatherAssetUrl(set, Number.isFinite(index) ? index : 0, style, fallback);
}

export default {
  COROS_CONFIG_DELETE_VALUE,
  WEATHER_ASSET_COUNTS,
  parseConfigPos,
  getWeatherCapability,
  weatherTemperatureGeometry,
  buildWeatherOverrides,
  weatherAssetUrl,
  weatherPreviewUrl,
};