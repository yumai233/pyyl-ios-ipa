const WATCHFACE_TARGETS = [
  { model: "pace-pro", label: "PACE Pro", firmwareType: "COROS W332", display: "amoled", previewSize: 416, sizes: [416, 800] },
  { model: "pace-4-pro", label: "PACE 4 Pro", firmwareType: "COROS W337", display: "amoled", previewSize: 466, sizes: [466, 800] },
  { model: "pace-4", label: "PACE 4", firmwareType: "COROS W336", display: "amoled", previewSize: 390, sizes: [390, 800] },
  { model: "pace-3", label: "PACE 3", firmwareType: "COROS W331", display: "mip", previewSize: 240, sizes: [240, 260, 280, 800] },
  { model: "nomad", label: "NOMAD", firmwareType: "COROS W942", display: "mip", previewSize: 260, sizes: [240, 260, 280, 800] },
  { model: "vertix-2", label: "VERTIX 2", firmwareType: "COROS B19", display: "mip", previewSize: 280, sizes: [240, 260, 280, 800] },
  { model: "vertix-2s", label: "VERTIX 2S", firmwareType: "COROS B19S", display: "mip", previewSize: 280, sizes: [240, 260, 280, 800] },
  { model: "apex-4", label: "APEX 4", firmwareType: "COROS W541", display: "mip", previewSize: 260, sizes: [240, 260, 280, 800] }
];
function getWatchfaceTarget(modelOrFirmware) {
  const value = modelOrFirmware?.trim().toLowerCase();
  return WATCHFACE_TARGETS.find(
    (target) => target.model === value || target.firmwareType.toLowerCase() === value
  );
}
function watchfaceTargetHardware(target) {
  return target.firmwareType.replace(/^COROS\s+/i, "");
}
function watchfaceTargetForModelNumber(modelNumber) {
  const value = modelNumber?.trim().toUpperCase();
  if (!value) return void 0;
  return [...WATCHFACE_TARGETS].sort((a, b) => watchfaceTargetHardware(b).length - watchfaceTargetHardware(a).length).find((target) => new RegExp(`\\b${watchfaceTargetHardware(target)}\\b`).test(value));
}
function watchfaceTargetForDeviceName(deviceName) {
  const model = deviceName?.trim().replace(/\s+[0-9A-F]{4,8}$/i, "").toUpperCase();
  return model ? WATCHFACE_TARGETS.find((target) => `COROS ${target.label}`.toUpperCase() === model) : void 0;
}
function connectedWatchfaceTarget(watch) {
  const byModel = watchfaceTargetForModelNumber(watch?.modelNumber);
  if (byModel) return { target: byModel, source: "model-number" };
  const byName = watchfaceTargetForDeviceName(watch?.deviceName);
  return byName ? { target: byName, source: "name" } : void 0;
}
function isValidatedWatch(watch) {
  return connectedWatchfaceTarget(watch)?.target.model === "pace-pro" && /(^|[^0-9.])3\.2008\.0($|[^0-9])/.test([watch?.firmwareRevision, watch?.softwareRevision].filter(Boolean).join(" "));
}
const THUMBNAILS = { 240: 182, 260: 197, 280: 212, 390: 295, 416: 315, 466: 353 };
function watchfaceBinTarget(target) {
  const screen = target.previewSize;
  return {
    model: target.model,
    label: target.label,
    screen,
    display: target.display,
    layout: `watchface_${screen}x${screen}`,
    magic: String(screen).split("").reverse().join("") + (target.display === "mip" ? "R" : "A"),
    thumbnail: THUMBNAILS[screen] ?? Math.round(screen * 0.7572)
  };
}
function watchfaceTargetsForMagic(magic) {
  return WATCHFACE_TARGETS.filter((target) => watchfaceBinTarget(target).magic === magic);
}
export {
  WATCHFACE_TARGETS,
  connectedWatchfaceTarget,
  getWatchfaceTarget,
  isValidatedWatch,
  watchfaceBinTarget,
  watchfaceTargetForDeviceName,
  watchfaceTargetForModelNumber,
  watchfaceTargetHardware,
  watchfaceTargetsForMagic
};
