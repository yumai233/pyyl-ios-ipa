/**
 * atomicFile.mjs — 先验证、再写临时件、回读核对、换名；失败保留旧文件/旧目录。
 *
 * 纯逻辑 + 注入文件操作（App 用 RNFS 适配器；Node 测试用 fs 适配器并注入写满/失败）。
 * 所有失败都抛带稳定 code 的 Error（DISK_FULL / WRITE_FAILED / VERIFY_FAILED），
 * 调用方必须显错，不许吞掉后继续写半截存档。
 */
function nonceOf(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function classifyIoError(error, what) {
  const raw = String((error && (error.message || error.code)) || error || '');
  const code = error && error.code ? String(error.code) : '';
  const diskFull = /ENOSPC|E_FULL|no space|not enough space|磁盘已满|空间不足/i.test(`${code} ${raw}`);
  const err = new Error(`${what}失败${diskFull ? '：存储空间不足' : `：${raw || '未知错误'}`}；原存档未改动`);
  err.code = diskFull ? 'DISK_FULL' : (code || 'WRITE_FAILED');
  return err;
}

/** 原子写文本文件。io: {exists, readFile(path,encoding), writeFile(path,text,encoding), moveFile, unlink} */
export async function atomicWriteText(path, text, io, options = {}) {
  if (typeof text !== 'string') throw Object.assign(new Error('写入内容不是文本'), {code: 'WRITE_INVALID'});
  if (options.maxChars && text.length > options.maxChars) {
    throw Object.assign(new Error(`写入内容 ${text.length} 字符超过上限 ${options.maxChars}`), {code: 'WRITE_TOO_LARGE'});
  }
  if (typeof options.validate === 'function') options.validate(text);
  if (!io || typeof io.writeFile !== 'function' || typeof io.moveFile !== 'function') {
    throw Object.assign(new Error('缺少文件写入能力'), {code: 'WRITE_UNAVAILABLE'});
  }
  const tmp = `${path}.tmp-${nonceOf('w')}`;
  const bak = `${path}.bak-${nonceOf('b')}`;
  let movedOld = false;
  try {
    try {
      await io.writeFile(tmp, text, 'utf8');
    } catch (e) { throw classifyIoError(e, '写临时文件'); }
    let back;
    try {
      back = await io.readFile(tmp, 'utf8');
    } catch (e) { throw classifyIoError(e, '回读临时文件'); }
    if (back !== text) {
      throw Object.assign(new Error('临时文件回读校验不一致；原存档未改动'), {code: 'VERIFY_FAILED'});
    }
    const exists = typeof io.exists === 'function' ? await io.exists(path) : false;
    if (exists) {
      try { await io.moveFile(path, bak); movedOld = true; }
      catch (e) { throw classifyIoError(e, '备份旧存档'); }
    }
    try { await io.moveFile(tmp, path); }
    catch (e) {
      if (movedOld) { try { await io.moveFile(bak, path); movedOld = false; } catch { /* 尽量恢复 */ } }
      throw classifyIoError(e, '替换目标文件');
    }
    if (movedOld && typeof io.unlink === 'function') {
      try { await io.unlink(bak); } catch { /* 旧备份清理失败不拦新存档 */ }
    }
    return {path, backup: null};
  } catch (e) {
    if (typeof io.unlink === 'function') { try { await io.unlink(tmp); } catch { /* 清理临时件 */ } }
    if (movedOld) {
      /* 旧档已被移走：确保放回（幂等，即使前面已恢复） */
      try {
        const exists = typeof io.exists === 'function' ? await io.exists(path) : false;
        if (!exists) await io.moveFile(bak, path);
      } catch { /* 恢复失败也在错误里体现 */ }
    }
    throw e;
  }
}

/**
 * 原子写目录：staging 全量写完后回读校验，再换名；失败保留旧目录。
 * files: [{path, text}]（文本；调用方可自行编码 base64 等）。
 * io: {exists, mkdir(path), writeFile(path,text,encoding), readFile, moveFile, unlink(path)}（unlink 需能删目录/文件）
 */
export async function atomicWriteDirectory(dir, files, io) {
  if (!Array.isArray(files)) throw Object.assign(new Error('目录写入清单不是数组'), {code: 'WRITE_INVALID'});
  if (!io || typeof io.mkdir !== 'function' || typeof io.writeFile !== 'function' || typeof io.moveFile !== 'function') {
    throw Object.assign(new Error('缺少目录写入能力'), {code: 'WRITE_UNAVAILABLE'});
  }
  const staging = `${dir}.staging-${nonceOf('s')}`;
  const backup = `${dir}.bak-${nonceOf('b')}`;
  let movedOld = false;
  try {
    try { await io.mkdir(staging); }
    catch (e) { throw classifyIoError(e, '创建临时目录'); }
    /* FX-2659（跟 Link 一样把 I/O 并行化）：源包快照动辄几百个条目，
       串行 writeFile + readFile 每条两次 RNFS 桥调用，进编辑器前会卡住整个 JS 线程。
       仍保持「staging 全量写完并回读校验后才换名」的原子语义；有界并发（8）。 */
    const writeConcurrency = Math.max(1, Math.min(8, files.length));
    let cursor = 0;
    let firstError = null;
    const worker = async () => {
      while (!firstError) {
        const index = cursor;
        cursor += 1;
        if (index >= files.length) return;
        const file = files[index];
        const dest = `${staging}/${file.path}`;
        try { await io.writeFile(dest, file.text, file.encoding || 'utf8'); }
        catch (e) { firstError = classifyIoError(e, `写 ${file.path} `); return; }
        let back;
        try { back = await io.readFile(dest, file.encoding || 'utf8'); }
        catch (e) { firstError = classifyIoError(e, `回读 ${file.path} `); return; }
        if (back !== file.text) {
          firstError = Object.assign(new Error(`${file.path} 回读校验不一致；原存档未改动`), {code: 'VERIFY_FAILED'});
          return;
        }
      }
    };
    await Promise.all(Array.from({length: writeConcurrency}, worker));
    if (firstError) throw firstError;
    const exists = typeof io.exists === 'function' ? await io.exists(dir) : false;
    if (exists) {
      try { await io.moveFile(dir, backup); movedOld = true; }
      catch (e) { throw classifyIoError(e, '备份旧目录'); }
    }
    try { await io.moveFile(staging, dir); }
    catch (e) {
      if (movedOld) { try { await io.moveFile(backup, dir); movedOld = false; } catch { /* 尽量恢复 */ } }
      throw classifyIoError(e, '替换目标目录');
    }
    if (movedOld && typeof io.unlink === 'function') {
      try { await io.unlink(backup); } catch { /* 旧备份清理失败不拦新存档 */ }
    }
    return {dir};
  } catch (e) {
    if (typeof io.unlink === 'function') { try { await io.unlink(staging); } catch { /* 清理临时目录 */ } }
    if (movedOld) {
      try {
        const exists = typeof io.exists === 'function' ? await io.exists(dir) : false;
        if (!exists) await io.moveFile(backup, dir);
      } catch { /* 恢复失败体现在错误里 */ }
    }
    throw e;
  }
}