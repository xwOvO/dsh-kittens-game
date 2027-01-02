// Keep the original message for local callers. The host selects the panel's
// translation after a Worker failure, including failures before a save loads.
const messages = {
  closed:['插件已关闭', 'The plugin is closed. Reopen the game to continue.'],
  crash:['游戏线程异常退出', 'The game stopped unexpectedly. Reopen the game and check your progress.'],
  stopped:['游戏线程已退出', 'The game has stopped. Reopen it to continue.'],
  busy:['另一实例正在使用这份存档，请先关闭该实例', 'This save is open in another instance. Close it there and retry.'],
  files:['无法读写本地游戏文件，请检查磁盘空间和读写权限后重试。', 'Could not read or write local game files. Check disk space and file permissions, then retry.'],
  failed:['游戏操作失败', 'The game could not complete this action.'],
  hostAction:['未知的宿主操作', 'Unknown host action.'],
  sourceLink:['本地游戏源记录无效，请运行 npm run source -- link <目录> 重新连接', 'Invalid local game source. Run npm run source -- link <directory> to reconnect it.'],
  sourceDirectory:['请检查 kittens 文件夹。', 'Check the kittens folder and retry.'],
  writeSource:['无法写入游戏目录，请检查 kittens 文件夹。', 'Could not write game files. Check the kittens folder and retry.'],
  outsideSource:['文件位于游戏目录之外', 'File outside the game folder'],
  sourceChanged:['游戏文件或许可发生变化，校验未通过。请恢复原文件后重试。', 'The game files or license failed verification. Restore the original files and retry.'],
  version:['不支持的游戏版本', 'Unsupported game version'],
  language:['不支持此语言', 'This language is unavailable.'],
  languageChanged:['语言文件发生变化，校验未通过', 'The language files failed verification.'],
  zipSize:['请选择有效的 ZIP 文件（最大 16 MB）。', 'Choose a valid ZIP file up to 16 MB.'],
  zipUnreadable:['无法读取 ZIP，请重新下载原版 ZIP。', 'Could not read this ZIP. Download the original ZIP again.'],
  zipFolder:['ZIP 中未找到唯一的原版游戏目录，请下载原版 ZIP。', 'The ZIP must contain exactly one game folder. Download the original ZIP.'],
  zipMissing:['ZIP 缺少游戏文件，请下载完整的原版 ZIP。', 'Game files are missing. Download the complete original ZIP.'],
  zipMismatch:['ZIP 版本不匹配或文件校验未通过，请点击「下载原版 ZIP」重新下载。', 'The ZIP version is incorrect or verification failed. Select “Download original ZIP” and try again.'],
  zipLanguage:['语言文件校验未通过，请重新下载原版 ZIP。', 'Language files failed verification. Download the original ZIP again.'],
  zipMissingLanguage:['ZIP 缺少当前存档的语言文件，请下载完整的原版 ZIP。', 'The ZIP is missing language files for this save. Download the complete original ZIP.'],
  zipInstall:['无法安装游戏文件，请检查本地存储和读写权限。', 'Could not install game files. Check disk space and file permissions.'],
  invalidRecord:['本地存档记录无效，已停止写入', 'The local save record is invalid. Saving has stopped.'],
  bulletin:['公告设置无效', 'Invalid announcement setting.'],
  writeLock:['当前实例没有存档写入权', 'This instance cannot write to the save.'],
  saveSize:['存档为空或过大', 'The save is empty or too large.'],
  saveFormat:['存档结构不完整或来自更新的引擎', 'The save is incomplete or comes from a newer game version.'],
  saveDecode:['无法解码原版存档', 'Could not decode this save. Check the exported text or file.'],
  loadSave:['原版引擎无法载入存档', 'The game could not load this save.'],
  importSave:['原版引擎无法导入存档', 'The game could not import this save.'],
  restoreSave:['无法恢复重置前的进度', 'Could not restore progress from before the reset.'],
  saveDamaged:['存档损坏，已停止写入', 'The save is damaged. Saving has stopped.'],
  stale:['操作已过期或当前不可用', 'This action has expired or is unavailable.'],
  stage:['这栋建筑已切换阶段，请重试', 'The building stage has changed. Try again.'],
  queue:['未知队列操作', 'Unknown queue action.'],
  quantity:['批量操作数量已过期，请重试', 'The batch quantity has changed. Try again.'],
  prompt:['请先处理确认窗口', 'Respond to the game prompt first.'],
  catchingUp:['正在补算进度，请稍后再试。', 'Catching up. Please try again in a moment.'],
  price:['价格已变化，请重新生成建议', 'The cost has changed. Request a new proposal.'],
  undo:['可撤销操作已变化，请重试', 'The action you can undo has changed. Check it and try again.'],
  saveChanged:['本地进度已变化，请重新确认导入', 'Local progress has changed. Review and confirm the import again.'],
  unsupported:['不支持此操作', 'This action is unsupported.'],
  challenge:['待开启的挑战已变化，请重试', 'The selected challenges have changed. Try again.'],
  tab:['未适配的标签页', 'Unsupported game tab'],
  nestedTab:['上游标签页不支持嵌套读取', 'The game cannot read a tab while another tab is loading.'],
  adapter:['上游接口不兼容', 'Incompatible game interface'],
  duplicateAction:['上游接口不兼容 · 重复的操作标识', 'Incompatible game interface · duplicate action ID']
}

export function playerError(key, detail) {
  const [zh,en] = messages[key]
  const suffix = detail ? ' · ' + detail : ''
  return Object.assign(new Error(zh + suffix), {english:en + suffix})
}
