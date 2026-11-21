const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

function cleanUpTempFile(tempPath, fileSystem, logger) {
  try {
    if (typeof fileSystem.unlinkSync === 'function') {
      const exists = typeof fileSystem.existsSync === 'function' ? fileSystem.existsSync(tempPath) : true;
      if (exists) {
        fileSystem.unlinkSync(tempPath);
      }
    }
  } catch (cleanupErr) {
    if (cleanupErr.code !== 'ENOENT') {
      logger.error(`[persistence] Failed to clean up temporary file "${tempPath}": ${cleanupErr.message}`, cleanupErr);
    }
  }
}

function quarantineCorruptedFile(filePath, fileSystem, logger) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const timestamp = Date.now();
  let corruptPath = path.join(dir, `${base}.corrupt-${timestamp}`);

  try {
    if (typeof fileSystem.existsSync === 'function' && fileSystem.existsSync(corruptPath)) {
      corruptPath = path.join(dir, `${base}.corrupt-${timestamp}-${Math.random().toString(36).slice(2, 6)}`);
    }
    fileSystem.renameSync(filePath, corruptPath);
    logger.warn(`[persistence] Quarantined corrupted file "${filePath}" to "${corruptPath}"`);
    return corruptPath;
  } catch (quarantineErr) {
    try {
      if (typeof fileSystem.copyFileSync === 'function') {
        fileSystem.copyFileSync(filePath, corruptPath);
        logger.warn(`[persistence] Preserved copy of corrupted file "${filePath}" to "${corruptPath}" after rename failure`);
        return corruptPath;
      }
    } catch {}
    logger.error(`[persistence] Failed to quarantine corrupted file "${filePath}" to "${corruptPath}": ${quarantineErr.message}`, quarantineErr);
    return null;
  }
}

function loadJson(filePath, fallback, options = {}) {
  const fileSystem = options.fs || fs;
  const logger = options.logger || console;

  let raw;
  try {
    raw = fileSystem.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      return fallback;
    }
    logger.error(`[persistence] Failed to read file "${filePath}": ${err.message}`, err);
    return fallback;
  }

  try {
    const parsed = JSON.parse(raw);
    if (typeof options.validate === 'function' && !options.validate(parsed)) {
      throw new Error('Persisted JSON failed validation check');
    }
    return parsed;
  } catch (parseErr) {
    logger.error(`[persistence] Failed to parse JSON from "${filePath}": ${parseErr.message}`, parseErr);
    quarantineCorruptedFile(filePath, fileSystem, logger);
    return fallback;
  }
}

function saveJsonAtomic(filePath, data, options = {}) {
  const fileSystem = options.fs || fs;
  const logger = options.logger || console;
  const space = options.space ?? 2;
  const replacer = options.replacer ?? null;

  let json;
  try {
    json = JSON.stringify(data, replacer, space);
    if (json === undefined) {
      json = 'null';
    }
    json += '\n';
  } catch (err) {
    logger.error(`[persistence] Failed to serialize JSON for "${filePath}": ${err.message}`, err);
    if (options.throwOnError) throw err;
    return false;
  }

  const dir = path.dirname(filePath);
  if (typeof fileSystem.mkdirSync === 'function') {
    try {
      fileSystem.mkdirSync(dir, { recursive: true });
    } catch (err) {
      logger.error(`[persistence] Failed to create directory "${dir}": ${err.message}`, err);
      if (options.throwOnError) throw err;
      return false;
    }
  }

  const base = path.basename(filePath);
  const randomSuffix = `${Date.now()}-${process.pid}-${randomUUID ? randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 8)}`;
  const tempPath = path.join(dir, `.${base}.tmp-${randomSuffix}`);

  try {
    fileSystem.writeFileSync(tempPath, json, 'utf8');
  } catch (writeErr) {
    logger.error(`[persistence] Failed to write temporary file "${tempPath}": ${writeErr.message}`, writeErr);
    cleanUpTempFile(tempPath, fileSystem, logger);
    if (options.throwOnError) throw writeErr;
    return false;
  }

  try {
    fileSystem.renameSync(tempPath, filePath);
  } catch (renameErr) {
    logger.error(`[persistence] Failed to atomically rename "${tempPath}" to "${filePath}": ${renameErr.message}`, renameErr);
    cleanUpTempFile(tempPath, fileSystem, logger);
    if (options.throwOnError) throw renameErr;
    return false;
  }

  return true;
}

module.exports = {
  loadJson,
  saveJsonAtomic,
  quarantineCorruptedFile
};
