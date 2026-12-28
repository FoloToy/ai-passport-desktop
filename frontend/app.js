'use strict';
/* AI Passport desktop UI. Plain JS, no external resources. */

const $ = (s, root = document) => root.querySelector(s);
const meta = name => $(`meta[name="${name}"]`).content;
const TOKEN = meta('plays-token');

/* ---------------- i18n ---------------- */
const I18N = {
  zh: {
    nav_library: '玩法社区', nav_motion: '体感专区', nav_settings: '设置',
    sidebar_title: '玩法分类', all_plays: '全部玩法', topics: '专题',
    hero_title: '玩法社区', hero_count: '款玩法', hero_sub: '把喜欢的创意，写进你的 AI Passport',
    featured_kicker: 'Curated by AI Passport', featured: '官方精选', featured_badge: '官方精选',
    tab_all: '全部玩法', search_ph: '搜索玩法、场景或创作者…',
    nav_search: '搜索',
    hs_recent: '最近搜索', hs_clear: '清空', hs_hot: '热门搜索', hs_hot_sub: '大家都在搜',
    hs_rec: '热门玩法推荐', hs_tab_hot: '热门排行', hs_tab_picks: '编辑精选', hs_all: '全部 →',
    hs_topic: '专区', hs_play: '去玩', hs_matching: '匹配玩法',
    hs_view_all: '查看全部搜索结果：', hs_empty: q => `没有找到包含「${q}」的玩法，试试按回车查看全部或选择下方热搜`,
    hs_active: q => `搜索「${q}」`, hs_clear_filter: '清除',
    sort_newest: '最新', sort_downloads: '下载', sort_hearts: '点赞', sort_comments: '讨论',
    dev_filter_all: '全部机型', dev_filter_motion: '体感版', dev_filter_standard: '标准版',
    motion_badge: 'MOTION', motion_only: '体感版专属',
    s_region: '区域与服务器', s_region_sub: '切换中国大陆（folotoy.cn）或国际（folotoy.com）社区与官方默认固件源。',
    region_cn: '中国大陆 · folotoy.cn', region_global: 'Global · folotoy.com', region_switched: '已切换服务器',
    app_update_title: '软件更新', app_update_check: '检查软件更新', app_update_checking: '正在检查更新…',
    app_update_latest: '已是最新版本', app_update_found: v => `发现新版本 v${v}`,
    app_update_pill: v => `新版本 v${v}`,
    app_update_modal_title: '发现新版本',
    app_update_current: '当前版本', app_update_latest_lbl: '最新版本',
    app_update_download: '立即下载升级', app_update_notes: '更新说明', app_update_err: '检查软件更新失败',
    app_update_later: '稍后提醒', app_update_skip: '忽略此版本', app_update_skipped: v => `已忽略 v${v} 启动提醒`,
    app_update_hint_mac: '点击下载最新 DMG 安装包，打开后拖入「应用程序」覆盖原应用即可完成升级。',
    app_update_hint_win: '点击下载最新安装程序，运行并覆盖安装即可完成升级。',
    app_update_hint_linux: '点击下载最新安装包，覆盖安装即可完成升级。',
    results: n => `共 ${n} 款玩法`, developer: '开发者', install: '安装', not_ready: '未下载', removed: '已下架',
    updated_today: '今日更新', updated_yesterday: '昨日更新', updated_days: n => `${n} 天前更新`,
    empty_title: '没有找到玩法', empty_sub: '换个关键词或分类试试',
    detail_title: '玩法详情', tab_intro: '玩法介绍', tab_usage: '使用说明', tab_changelog: '更新日志',
    nothing_here: '暂无内容', flash_device: '安装到设备', flash_hint: '安装会覆盖设备上当前的玩法。',
    open_folder: '打开文件夹', open_web: '网页版', firmware: '固件', size: '大小',
    no_firmware: '固件还没有下载，第一次安装时会自动下载并保存，下次不用再下载。', removed_note: '该玩法已从社区下架，本地仍保留了一份。',
    downloads: '下载', hearts: '点赞', favorites: '收藏', comments: '评论',
    // onboarding
    welcome_title: '欢迎使用 AI Passport',
    welcome_sub: '首次使用需要把玩法社区的玩法信息和图片下载到电脑上，之后不联网也能浏览。固件在第一次安装某个玩法时下载，下载过的会保存下来，下次安装不用再下载。',
    folder_label: '玩法存储目录', change: '更改', start_update: '开始更新',
    fact_plays: '玩法数量', fact_size: '预计占用', fact_free: '可用空间', about_n: n => `约 ${n}`,
    unknown: '未知', path_ph: '输入一个完整的文件夹路径',
    // sync
    sync_title: '更新玩法库', sync_running: '正在更新…', sync_done: '更新完成', sync_failed: '更新失败', sync_cancelled: '已停止更新',
    phase_listing: '正在获取玩法列表', phase_topics: '正在获取专题', phase_planning: '正在检查本地文件',
    phase_catalog: '正在下载玩法信息和图片', phase_firmware: '正在下载固件', phase_indexing: '正在整理玩法库', phase_moving: '正在迁移玩法目录',
    throttled: s => `固件服务器限流中，${s} 后自动继续`, firmware_progress: (a, b) => `固件 ${a} / ${b}`, pill_firmware: '下载固件', pill_wait: '等待服务器',
    browse_while: '玩法信息已就绪，可以先浏览；固件会在后台继续下载。', no_fw_btn: '暂无固件',
    fetch_title: '正在下载这个玩法的固件…', fetch_wait: s => `固件服务器繁忙，请在 ${s} 后重试。`, fetch_queue: '已插队到下载队列最前面…',
    done_count: '已完成', total_count: '总数', failed_count: '失败', downloaded: '已下载', speed: '速度',
    stop: '停止', close: '关闭', retry_failed: '重新下载失败项', run_in_bg: '后台运行', continue_update: '继续更新',
    added: n => `新增 ${n}`, updated: n => `更新 ${n}`, removed_n: n => `下架 ${n}`,
    sync_pill: '更新中', update_available: '有新玩法', update_now: '立即更新',
    banner_incomplete: '上次更新没有完成，部分玩法还不能安装。', banner_update: n => `玩法社区有 ${n} 个新玩法或更新。`,
    move_title: '迁移玩法目录', moving_pill: '迁移中',
    // flash
    flash_title: '安装到设备', step_connect: '用 USB 数据线把 AI Passport 连接到电脑，然后选择设备。',
    searching: '正在查找设备…', no_ports: '没有找到设备。请检查：① 设备已开机并用 USB 线连到电脑；② 数据线能传数据（有些线只能充电）；③ 换一个 USB 口并关闭其他串口工具。列表会自动刷新。',
    no_passport: '没有找到 AI Passport，下面只有其他串口设备。请插好 AI Passport，列表会自动刷新；不确定时不要选其他设备。',
    r_not_seen: '还没有发现任何 AI Passport。请确认设备已开机、数据线能传数据，或重新插拔并换一个 USB 口。',
    r_waited: (s, max) => `已等待 ${s} 秒（最多 ${max} 秒）`,
    err_port_permission: '没有权限打开设备的串口。Linux 上请安装 .deb 安装包（会自动设置设备权限），然后重新插拔设备；也可以运行 sudo usermod -aG dialout $USER，注销后重新登录。',
    err_no_device: '没有找到设备：所选的串口已经不在了。请插好设备，点"刷新"后重新选择。',
    port_conflict: '端口冲突', port_conflict_help: '多个设备报告了同一个串口。请只连接要安装的 AI Passport，重新插拔后点击刷新；若仍冲突，请在 Windows 设备管理器中核对端口编号。', err_port_conflict: '串口对应多个设备，已停止安装。请排除端口冲突后刷新重试。',
    port_recommended: 'AI Passport', refresh: '刷新', start_flash: '开始安装', cancel: '取消',
    flash_warn: '安装过程中请勿拔出设备或关闭本程序。',
    stage_checking: '正在校验固件', stage_connecting: '正在连接设备', stage_writing: '正在写入固件',
    stage_verifying: '正在校验写入结果', stage_resetting: '正在重启设备',
    flash_done: '安装完成', flash_done_sub: '设备已自动重启，正在进入新玩法。', flash_done_replug: '设备没有自动重启，请拔插一次 USB。', flash_failed: '安装失败',
    retry: '重试', done: '完成', log: '详细日志', chip: '芯片', mac: 'MAC', flash_size: 'Flash',
    // settings
    settings_title: '设置', s_library: '玩法存储目录', s_library_sub: '玩法、图片和固件都保存在这里。',
    change_dir: '更改目录', reveal: '在访达中打开', reveal_win: '在资源管理器中打开', usage: '已占用', files: '文件数', free: '可用空间',
    s_data: '在线浏览与离线缓存', s_data_sub: '桌面端默认直接通过 Web API 实时加载玩法社区（与手机 App 一致，不提前下载，启动更快）。固件在第一次安装时按需下载并缓存在本地；如确需无网浏览，也可手动缓存封面图。',
    mode_label: '当前模式', mode_online: '在线模式（默认，实时获取）', mode_offline: '在线优先（含离线备用缓存）',
    offline_download: '可选：离线缓存封面',
    online_loading: '正在加载在线玩法…', online_err_title: '暂时无法连接玩法社区', online_err_sub: '请检查网络连接后重试，或前往设置进行离线下载。',
    open_settings: '前往设置', refresh_online: '刷新',
    last_sync: '上次更新',
    never: '从未更新', plays_ready: '已下载固件', check_update: '检查更新', checking: '正在检查…',
    up_to_date: '已是最新', status: '状态', complete: '完整', incomplete: '未完成',
    s_language: '语言', lang_auto: '跟随系统', s_about: '关于', version: '版本', worker: '刷机组件',
    worker_ok: '已就绪', worker_missing: '缺失（请使用完整安装包）', source: '数据来源', operator: '运营主体',
    move_q: '要把现有的玩法一起迁移到新目录吗？', move_yes: '迁移现有玩法', move_no: '只切换目录',
    move_no_sub: '新目录中没有玩法时，需要重新下载。',
    dir_changed: '玩法目录已更改', saved: '已保存',
    // errors
    err_network: '网络连接失败，请检查网络后重试。', err_disk_space: '磁盘空间不足。', err_busy: '有任务正在进行，请稍后再试。',
    err_target: '无法写入所选目录。', err_not_empty: '新目录不是空的，请选择一个空文件夹。', err_path: '目录无效。',
    err_wrong_chip: '检测到的芯片不是 ESP32-C3，这不是 AI Passport。', err_secure: '设备开启了安全启动或 Flash 加密，无法安装。',
    err_flash_size: '设备 Flash 容量不足 8 MB。', err_connect: '无法连接设备。请确认设备已开机，重新插拔或换一根能传数据的数据线后重试。',
    err_checksum: '固件校验失败，请重新更新玩法库。', err_image: '固件文件无效。', err_image_chip: '该固件不是为 AI Passport (ESP32-C3) 构建的。',
    err_worker: '刷机组件不可用。', err_other: '发生错误。', err_no_picker: '请直接输入文件夹路径。',
    err_rate_limited: '固件服务器繁忙，请稍后重试。', err_no_firmware: '这个玩法没有可下载的固件。', err_not_ready: '固件还没有下载。',
    // factory restore
    nav_restore: '设备工具', tools_title: '设备工具', tools_lead: '备份或恢复 AI Passport 上的固件。两个工具都会自动找到设备，不用选串口。', restore_title: '恢复出厂',
    backup_title: '备份固件', backup_lead: '把设备上现有的固件完整读出来，保存到电脑上（8 MB）。只读取，不会改动设备。安装新玩法或恢复出厂前，可以先备份一份。',
    backup_start: '开始备份', backup_again: '再备份一次', b_idle_sub: '连接一台 AI Passport 后点“开始备份”；等待连接时按提示拔插一次 USB。',
    b_backup: '正在读取固件', b_backup_sub: '大约需要 1–3 分钟，请保持设备连接', b_verifying: '正在核对备份', b_verifying_sub: '和设备上的内容逐字节比对',
    b_done: '备份完成', b_done_sub: '固件已保存，并与设备上的内容核对一致。', b_failed: '备份没有完成', b_saved_to: '保存位置',
    b_warn: '备份过程中请勿拔出设备。备份只读取设备，不会写入任何内容。', r_busy_backup: '正在备份固件，完成后才能开始其他操作。', r_busy_restore: '正在恢复出厂，完成后才能开始其他操作。',
    restore_lead: '把 AI Passport 恢复成出厂固件。适用于安装玩法后无法启动、反复重启，或连接电脑后很快断开的情况。',
    restore_step1: '只连接一台需要恢复的 AI Passport', restore_step2: '点击“一键恢复出厂”；等待连接时，按提示拔插一次 USB',
    restore_start: '一键恢复出厂', restore_confirm: '请确认电脑只连接了一台 AI Passport。开始后请勿拔线，也不要关闭本程序。',
    restore_go: '开始恢复', r_warn: '恢复过程中请勿拔出设备或关闭本程序。', restore_stop: '停止', restore_stopping: '正在安全停止…', restore_again: '再次恢复',
    r_idle: '准备就绪', r_idle_sub: '无需选择串口，程序会自动找到设备。',
    r_preparing: '正在准备恢复', r_preparing_sub: '正在进行安全检查',
    r_waiting: '正在等待设备', r_replug: '如果设备没有出现，请拔插一次 USB。', r_multiple: '检测到多台设备，请只保留需要恢复的那一台。',
    r_code43: p => `Windows 报告设备 USB 异常（${p}），请拔插一次设备。`,
    r_connecting: '设备已连接', r_connecting_sub: '正在检查设备',
    r_backup: '正在备份', r_backup_sub: '请保持设备连接',
    r_writing: '正在写入出厂固件', r_writing_sub: '请勿拔线或关闭本程序',
    r_verifying: '正在校验恢复结果', r_verifying_sub: '马上就好，请勿拔线',
    r_resetting: '正在重启设备', r_resetting_sub: '马上就好',
    r_done: '恢复出厂成功', r_done_sub: '设备已自动重启。', r_done_replug: '设备没有自动重启，请拔插一次 USB。',
    r_failed: '没有恢复成功', r_failed_sub: '拔插设备后可以再试一次。',
    r_cancelled: '已停止', r_cancelled_sub: '没有写入任何内容。',
    r_busy_flash: '正在安装玩法，完成后才能恢复出厂。',
    r_blank_id: '设备的身份区（序列号和密钥）是空的。出厂固件已写入，但设备可能无法联网认证，请联系 FoloToy 并提供 MAC 地址。',
    r_unknown_id: '没有在设备的身份区找到完整的序列号和密钥。如果设备无法联网认证，请联系 FoloToy 并提供 MAC 地址。',
    open_backup: '打开备份文件夹', r_options: '选项', r_backup_dir: '备份位置', r_full: '同时备份整片 Flash（推荐，约 8 MB，多花 1–2 分钟）',
    r_safety: '恢复时不会擦除整片 Flash，也不会改写设备的身份区（序列号和密钥）。写入前会先备份，写入后会逐段校验。',
    r_fw: '出厂固件', restore_link: '设备无法启动？试试恢复出厂',
    cardid_overwritten: '这个玩法覆盖了设备的身份区（序列号和密钥）。改动前的内容已备份到备份文件夹，需要时可联系 FoloToy 恢复。',
    err_not_found: '150 秒内没有找到设备。请确认设备已开机、关闭其他串口工具，重新插拔数据线后重试。',
    err_firmware: '内置的出厂固件校验失败，请重新安装本程序。', err_backup: '读取设备备份失败，请拔插设备后重试。',
    err_write: '写入或校验出厂固件失败。请不要拔线，直接再恢复一次。', err_cardid_changed: '严重错误：设备身份区在恢复过程中发生了变化。请停止使用这台设备，并联系 FoloToy。',
    err_backup_dir: '无法写入备份目录。', err_not_cancellable: '已开始写入，为避免设备损坏，会等写入和校验完成。', err_cancelled: '已停止。',
  },
  en: {
    nav_library: 'Plays', nav_motion: 'Motion', nav_settings: 'Settings',
    sidebar_title: 'Categories', all_plays: 'All Apps', topics: 'Collections',
    hero_title: 'Plays', hero_count: 'plays', hero_sub: 'Flash ideas you love onto your AI Passport',
    featured_kicker: 'Curated by AI Passport', featured: 'Official Picks', featured_badge: 'Official Pick',
    tab_all: 'All Apps', search_ph: 'Search apps, scenes, or creators…',
    nav_search: 'Search',
    hs_recent: 'Recent searches', hs_clear: 'Clear', hs_hot: 'Trending searches', hs_hot_sub: 'Popular now',
    hs_rec: 'Popular plays', hs_tab_hot: 'Top', hs_tab_picks: 'Picks', hs_all: 'All →',
    hs_topic: 'Topic', hs_play: 'Play', hs_matching: 'Matching plays',
    hs_view_all: 'Search all plays for:', hs_empty: q => `No direct matches for "${q}". Press Enter or pick a trending topic below.`,
    hs_active: q => `Search "${q}"`, hs_clear_filter: 'Clear',
    sort_newest: 'Latest', sort_downloads: 'Downloads', sort_hearts: 'Likes', sort_comments: 'Discussed',
    dev_filter_all: 'All models', dev_filter_motion: 'Motion', dev_filter_standard: 'Standard',
    motion_badge: 'MOTION', motion_only: 'Motion Only',
    s_region: 'Region & Server', s_region_sub: 'Switch between China (folotoy.cn) and Global (folotoy.com) community and default firmware servers.',
    region_cn: 'China · folotoy.cn', region_global: 'Global · folotoy.com', region_switched: 'Server switched',
    app_update_title: 'App updates', app_update_check: 'Check for app updates', app_update_checking: 'Checking for updates…',
    app_update_latest: 'Up to date', app_update_found: v => `New version v${v} available`,
    app_update_pill: v => `Update v${v}`,
    app_update_modal_title: 'Update Available',
    app_update_current: 'Current', app_update_latest_lbl: 'Latest',
    app_update_download: 'Download Update', app_update_notes: 'Release notes', app_update_err: 'Update check failed',
    app_update_later: 'Remind Later', app_update_skip: 'Skip This Version', app_update_skipped: v => `Skipped startup reminder for v${v}`,
    app_update_hint_mac: 'Download the latest DMG installer, open it, and drag the app into Applications to replace the old version.',
    app_update_hint_win: 'Download and run the latest installer to upgrade in place.',
    app_update_hint_linux: 'Download the latest package to upgrade your installation.',
    results: n => `${n} plays`, developer: 'by', install: 'Install', not_ready: 'Not downloaded', removed: 'Removed',
    updated_today: 'Updated today', updated_yesterday: 'Updated yesterday', updated_days: n => `Updated ${n}d ago`,
    empty_title: 'No plays found', empty_sub: 'Try another keyword or filter',
    detail_title: 'App details', tab_intro: 'Overview', tab_usage: 'How to use', tab_changelog: 'Changelog',
    nothing_here: 'Nothing here yet', flash_device: 'Install via USB', flash_hint: 'Installing replaces the current play on your device.',
    open_folder: 'Show files', open_web: 'Web page', firmware: 'Firmware', size: 'Size',
    no_firmware: 'Firmware downloads automatically on first install and is cached locally.', removed_note: 'Removed from the community; a local copy is kept.',
    downloads: 'Downloads', hearts: 'Likes', favorites: 'Saves', comments: 'Comments',
    welcome_title: 'Welcome to AI Passport',
    welcome_sub: 'Download the play catalog and images once to browse offline. Firmware is fetched on demand when you install.',
    folder_label: 'Library folder', change: 'Change', start_update: 'Start download',
    fact_plays: 'Plays', fact_size: 'Estimated size', fact_free: 'Free space', about_n: n => `~${n}`,
    unknown: 'Unknown', path_ph: 'Enter full folder path',
    sync_title: 'Update library', sync_running: 'Updating…', sync_done: 'Update complete', sync_failed: 'Update failed', sync_cancelled: 'Update stopped',
    phase_listing: 'Fetching plays list', phase_topics: 'Fetching collections', phase_planning: 'Checking local files',
    phase_catalog: 'Downloading play info and images', phase_firmware: 'Downloading firmware', phase_indexing: 'Building library', phase_moving: 'Moving library folder',
    throttled: s => `Server rate-limited; resuming in ${s}`, firmware_progress: (a, b) => `Firmware ${a} / ${b}`, pill_firmware: 'Firmware', pill_wait: 'Waiting',
    browse_while: 'Catalog is ready; firmware continues downloading in the background.', no_fw_btn: 'No firmware',
    fetch_title: 'Downloading firmware…', fetch_wait: s => `Firmware server busy. Retry in ${s}.`, fetch_queue: 'Prioritized in download queue…',
    done_count: 'Done', total_count: 'Total', failed_count: 'Failed', downloaded: 'Downloaded', speed: 'Speed',
    stop: 'Stop', close: 'Close', retry_failed: 'Retry failed', run_in_bg: 'Background', continue_update: 'Continue',
    added: n => `${n} new`, updated: n => `${n} updated`, removed_n: n => `${n} removed`,
    sync_pill: 'Updating', update_available: 'New apps', update_now: 'Update now',
    banner_incomplete: 'Last update was interrupted; some plays are not ready yet.', banner_update: n => `${n} new or updated plays available.`,
    move_title: 'Move library', moving_pill: 'Moving',
    flash_title: 'Install to device', step_connect: 'Connect AI Passport via USB data cable, then pick the port.',
    searching: 'Looking for devices…', no_ports: 'No device found. Make sure it is powered on, use a data USB cable plugged directly into your computer, or try another USB port.',
    no_passport: 'No AI Passport detected. Only other serial ports are listed.',
    r_not_seen: 'No AI Passport detected yet. Make sure it is powered on, check your data cable, or replug into another USB port.',
    r_waited: (s, max) => `Waited ${s}s (max ${max}s)`,
    err_port_permission: 'No permission to open the serial port. On Linux, install the .deb package and replug, or add your user to the dialout group.',
    err_no_device: 'Selected port disappeared. Reconnect AI Passport and refresh.',
    port_conflict: 'Port conflict', port_conflict_help: 'Multiple devices share this port. Connect only one AI Passport, replug, and refresh.', err_port_conflict: 'Stopped: multiple devices share this port. Resolve the conflict and refresh.',
    port_recommended: 'AI Passport', refresh: 'Refresh', start_flash: 'Install', cancel: 'Cancel',
    flash_warn: 'Do not unplug the device or quit the app while installing.',
    stage_checking: 'Checking firmware', stage_connecting: 'Connecting', stage_writing: 'Writing firmware',
    stage_verifying: 'Verifying', stage_resetting: 'Restarting device',
    flash_done: 'Installed', flash_done_sub: 'Device restarted into the new app.', flash_done_replug: 'Device did not auto-restart. Unplug and replug USB.', flash_failed: 'Install failed',
    retry: 'Retry', done: 'Done', log: 'Details', chip: 'Chip', mac: 'MAC', flash_size: 'Flash',
    settings_title: 'Settings', s_library: 'Library folder', s_library_sub: 'Plays, images, and cached firmware live here.',
    change_dir: 'Change folder', reveal: 'Show in Finder', reveal_win: 'Show in Explorer', usage: 'Used', files: 'Files', free: 'Free space',
    s_data: 'Online browsing & cache', s_data_sub: 'Desktop loads the live community catalog via Web API by default (same as mobile apps, zero upfront downloads). Firmware downloads on demand when flashing; optionally cache cover images for offline browsing.',
    mode_label: 'Mode', mode_online: 'Online (default, live)', mode_offline: 'Online-first (with offline fallback)',
    offline_download: 'Optional: cache covers offline',
    online_loading: 'Loading plays online…', online_err_title: 'Unable to reach community', online_err_sub: 'Check your network and retry, or manage offline downloads in Settings.',
    open_settings: 'Settings', refresh_online: 'Refresh',
    last_sync: 'Last update',
    never: 'Never', plays_ready: 'Cached firmware', check_update: 'Check library updates', checking: 'Checking…',
    up_to_date: 'Up to date', status: 'Status', complete: 'Complete', incomplete: 'Incomplete',
    s_language: 'Language', lang_auto: 'System', s_about: 'About', version: 'Version', worker: 'Flasher',
    worker_ok: 'Ready', worker_missing: 'Missing', source: 'Source', operator: 'Operator',
    move_q: 'Move existing plays to the new folder?', move_yes: 'Move plays', move_no: 'Switch folder only',
    move_no_sub: 'If the new folder is empty, sync again to download plays.',
    dir_changed: 'Library folder updated', saved: 'Saved',
    err_network: 'Network error. Check your connection and retry.', err_disk_space: 'Not enough disk space.', err_busy: 'Another task is running. Try again later.',
    err_target: 'Cannot write to the selected folder.', err_not_empty: 'The new folder is not empty. Choose an empty folder.', err_path: 'Invalid folder.',
    err_wrong_chip: 'Detected chip is not ESP32-C3 (not an AI Passport).', err_secure: 'Secure Boot or Flash Encryption is enabled; cannot install.',
    err_flash_size: 'Device flash is smaller than 8 MB.', err_connect: 'Cannot connect. Make sure the device is powered on, replug the cable, or try another data USB cable.',
    err_checksum: 'Firmware checksum mismatch. Update the library and retry.', err_image: 'Invalid firmware file.', err_image_chip: 'Firmware is not built for ESP32-C3.',
    err_worker: 'Flasher unavailable.', err_other: 'Something went wrong.', err_no_picker: 'Enter the folder path directly.',
    err_rate_limited: 'Firmware server busy. Try again shortly.', err_no_firmware: 'No downloadable firmware for this app.', err_not_ready: 'Firmware not downloaded yet.',
    // factory restore
    nav_restore: 'Device tools', tools_title: 'Device tools', tools_lead: 'Back up or restore AI Passport firmware automatically via USB.', restore_title: 'Restore Default',
    backup_title: 'Back up firmware', backup_lead: 'Save the full 8 MB flash from your device to this computer (read-only).',
    backup_start: 'Start backup', backup_again: 'Back up again', b_idle_sub: 'Connect one AI Passport and click Start backup.',
    b_backup: 'Reading firmware', b_backup_sub: 'Takes 1–3 minutes; keep connected', b_verifying: 'Verifying backup', b_verifying_sub: 'Checking MD5 against the device',
    b_done: 'Backup complete', b_done_sub: 'Saved and verified against the device.', b_failed: 'Backup failed', b_saved_to: 'Saved to',
    b_warn: 'Keep the device connected during backup. Nothing is written to the device.', r_busy_backup: 'Backup in progress. Wait for it to finish.', r_busy_restore: 'Restore in progress. Wait for it to finish.',
    restore_lead: 'Restore official default firmware on your AI Passport. Automatically matches your device edition online, with bundled offline fallback.',
    restore_step1: 'Connect only the AI Passport to restore', restore_step2: 'Click Restore Default; replug USB-C once if prompted',
    restore_start: 'Restore Default', restore_confirm: 'Confirm only one AI Passport is connected. Do not unplug or quit during restore.',
    restore_go: 'Start restore', r_warn: 'Do not unplug the device or quit the app during restore.', restore_stop: 'Stop', restore_stopping: 'Stopping safely…', restore_again: 'Restore again',
    r_idle: 'Ready', r_idle_sub: 'The app detects your device automatically.',
    r_preparing: 'Preparing', r_preparing_sub: 'Running safety checks',
    r_waiting: 'Waiting for device', r_replug: 'Unplug and replug USB once if nothing happens.', r_multiple: 'Multiple devices connected. Keep only one plugged in.',
    r_code43: p => `Windows reported a USB error on ${p}. Replug the device once.`,
    r_connecting: 'Device connected', r_connecting_sub: 'Checking device',
    r_backup: 'Backing up', r_backup_sub: 'Keep connected',
    r_writing: 'Writing default firmware', r_writing_sub: 'Do not unplug or quit',
    r_verifying: 'Verifying', r_verifying_sub: 'Almost done; do not unplug',
    r_resetting: 'Restarting device', r_resetting_sub: 'Almost done',
    r_done: 'Default firmware restored', r_done_sub: 'Device has restarted.', r_done_replug: 'Device did not auto-restart. Unplug and replug USB.',
    r_failed: 'Restore failed', r_failed_sub: 'Replug the device and try again.',
    r_cancelled: 'Stopped', r_cancelled_sub: 'Nothing was written.',
    r_busy_flash: 'An app is being installed. Wait for it to finish.',
    r_blank_id: 'Device identity area is empty. Firmware is restored, but online auth may fail. Contact FoloToy with the MAC address.',
    r_unknown_id: 'Incomplete identity area detected. Contact FoloToy with the MAC address if online auth fails.',
    open_backup: 'Open backup folder', r_options: 'Options', r_backup_dir: 'Backup folder', r_full: 'Back up full 8 MB flash first (recommended)',
    r_safety: 'Never erases the whole flash or overwrites an intact identity area. Backs up before writing and verifies every segment.',
    r_fw: 'Default firmware', restore_link: 'Device won’t boot? Restore Default',
    cardid_overwritten: 'This app overwrote the identity area. A backup was saved in your backup folder; contact FoloToy if recovery is needed.',
    err_not_found: 'No device found within 150s. Make sure the device is powered on, close other serial tools, replug USB, and retry.',
    err_firmware: 'Official firmware check failed. Retry or reinstall the app.', err_backup: 'Backup read failed. Replug and retry.',
    err_write: 'Write or verify failed. Keep plugged in and retry.', err_cardid_changed: 'Critical: identity area changed during restore. Stop using this device and contact FoloToy.',
    err_backup_dir: 'Cannot write to backup folder.', err_not_cancellable: 'Writing has started; waiting for write and verify to complete safely.', err_cancelled: 'Stopped.',
  },
};

let lang = 'zh';
const t = (key, ...args) => {
  const v = (I18N[lang] && I18N[lang][key]) ?? I18N.zh[key] ?? key;
  return typeof v === 'function' ? v(...args) : v;
};
const pick = text => (text ? (lang === 'en' ? text.en || text.zh : text.zh || text.en) || '' : '');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const media = p => (!p ? '' : /^https?:\/\//i.test(p) ? p : '/media/' + p.split('/').map(encodeURIComponent).join('/'));
const errText = (code, fallback) => (I18N.zh['err_' + code] ? t('err_' + code) : fallback || t('err_other'));

function fmtBytes(n) {
  if (!n && n !== 0) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i >= 2 ? n.toFixed(1) : Math.round(n)) + ' ' + u[i];
}
const fmtNum = n => (n >= 10000 ? (n / 10000).toFixed(1) + (lang === 'zh' ? '万' : '0k') : String(n || 0));
const fmtTime = s => (s ? new Date(s).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', { hour12: false }) : t('never'));

function countdown(until) {
  const ms = new Date(until) - Date.now();
  if (!until || ms <= 0 || until[0] === '0') return '';
  const sec = Math.ceil(ms / 1000);
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

function updatedLabel(play) {
  if (!play.updatedAt) return '';
  const days = Math.floor((Date.now() - new Date(play.updatedAt)) / 86400000);
  if (days < 0 || days > 7) return '';
  return days === 0 ? t('updated_today') : days === 1 ? t('updated_yesterday') : t('updated_days', days);
}

/* ---------------- icons ---------------- */
const ICON = {
  search: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  download: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14"/></svg>',
  heart: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
  bookmark: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 4h12v16l-6-4-6 4z"/></svg>',
  chat: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 5h16v11H8l-4 4z"/></svg>',
  close: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  left: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M15 6l-6 6 6 6"/></svg>',
  right: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M9 6l6 6-6 6"/></svg>',
  folder: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h6l2 2h10v11H3z"/></svg>',
  usb: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v14m0 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0-6 4-3V6m-4 8-4-3V8"/></svg>',
  restore: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/></svg>',
  wifi: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.6a10 10 0 0 1 14 0"/><path d="M8.5 16.1a5 5 0 0 1 7 0"/><path d="M2 8.8a15 15 0 0 1 20 0"/><circle cx="12" cy="19.5" r="1.2" fill="currentColor" stroke="none"/></svg>',
  shield: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 5 6v6c0 5 3.5 8.3 7 9.5 3.5-1.2 7-4.5 7-9.5V6l-7-3z"/></svg>',
  archive: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 13h4"/></svg>',
  bluetooth: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m7 7 10 10-5 4V3l5 4L7 17"/></svg>',
  file: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/></svg>',
  apps: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/></svg>',
  star: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8 6.2 20.9l1.1-6.5-4.7-4.6 6.5-.9z"/></svg>',
  heartLg: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20.5s-7.5-4.6-7.5-10.3A4.3 4.3 0 0 1 12 7.3a4.3 4.3 0 0 1 7.5 2.9c0 5.7-7.5 10.3-7.5 10.3z"/></svg>',
  history: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3.5 2"/></svg>',
  mail: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>',
  settings: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  update: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0-4-4m4 4 4-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>',
  user: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>',
  doc: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/></svg>',
  logout: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>',
};

/** Canonical 24x24 AI Passport DeviceIcon SVG (exact geometry from Android DeviceIcon.kt). */
function deviceIconSvg(size = 18, selected = false) {
  return `<svg class="device-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">`
    + (selected ? '<rect x="7.6" y="5.0" width="7.4" height="8.6" rx="1.0" fill="currentColor" fill-opacity="0.35"/>' : '')
    + '<rect x="5.25" y="1.6" width="13.5" height="20.8" rx="2.6" stroke="currentColor" stroke-width="1.6"/>'
    + '<rect x="7.6" y="5.0" width="7.4" height="8.6" rx="1.0" stroke="currentColor" stroke-width="1.3"/>'
    + '<rect x="7.6" y="15.6" width="6.2" height="4.6" rx="0.9" stroke="currentColor" stroke-width="1.3"/>'
    + '<rect x="10.2" y="3.0" width="3.6" height="1.3" rx="0.65" fill="currentColor"/>'
    + '<rect x="15.9" y="8.6" width="1.4" height="1.4" rx="0.7" fill="currentColor"/>'
    + '<rect x="15.2" y="15.6" width="1.6" height="4.6" rx="0.8" fill="currentColor"/>'
    + '<rect x="18.75" y="5.0" width="1.0" height="1.8" rx="0.5" fill="currentColor"/>'
    + '<rect x="18.75" y="8.0" width="1.0" height="1.8" rx="0.5" fill="currentColor"/>'
    + '<rect x="18.75" y="11.0" width="1.0" height="1.8" rx="0.5" fill="currentColor"/>'
    + '<rect x="4.25" y="5.0" width="1.0" height="2.8" rx="0.5" fill="currentColor"/>'
    + '</svg>';
}

/** 24x24 Plays (GridView) nav icon matching Android Icons.Outlined/Filled.GridView. */
function playsIconSvg(size = 18, selected = false) {
  if (selected) {
    return `<svg class="nav-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">`
      + '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/>'
      + '<rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></svg>';
  }
  return `<svg class="nav-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">`
    + '<rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/>'
    + '<rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"/></svg>';
}

/** 24x24 Me (Person) nav icon matching Android Icons.Outlined/Filled.Person. */
function meIconSvg(size = 18, selected = false) {
  if (selected) {
    return `<svg class="nav-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">`
      + '<circle cx="12" cy="8" r="4.2"/><path d="M4.2 19.5c0-3.6 3.5-6 7.8-6s7.8 2.4 7.8 6a1.5 1.5 0 0 1-1.5 1.5H5.7a1.5 1.5 0 0 1-1.5-1.5z"/></svg>';
  }
  return `<svg class="nav-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`
    + '<circle cx="12" cy="8" r="3.8"/><path d="M4.8 19.8c.5-3.4 3.4-5.5 7.2-5.5s6.7 2.1 7.2 5.5"/></svg>';
}

function searchIconSvg(size = 16) {
  return `<svg class="nav-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>`;
}

/** 24x24 Motion Zone gamepad nav icon. */
function motionIconSvg(size = 18, selected = false) {
  const fill = selected ? 'fill="currentColor" fill-opacity="0.22"' : 'fill="none"';
  return `<svg class="nav-icon" width="${size}" height="${size}" viewBox="0 0 24 24" ${fill} stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`
    + '<path d="M6.5 7.5h11a4.5 4.5 0 0 1 4.4 5.4l-.9 4.2a2.6 2.6 0 0 1-4.5 1.1l-1.9-2a1.6 1.6 0 0 0-1.15-.5h-2.9a1.6 1.6 0 0 0-1.15.5l-1.9 2a2.6 2.6 0 0 1-4.5-1.1l-.9-4.2A4.5 4.5 0 0 1 6.5 7.5Z"/>'
    + '<path d="M8.5 10.5v3M7 12h3"/>'
    + '<circle cx="15.2" cy="11.2" r=".9" fill="currentColor" stroke="none"/>'
    + '<circle cx="17.2" cy="12.8" r=".9" fill="currentColor" stroke="none"/></svg>';
}

/* ---------------- API ---------------- */
async function api(path, body, timeoutMs = 0) {
  const opt = { headers: { 'X-Plays-Token': TOKEN } };
  if (body !== undefined) {
    opt.method = 'POST';
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  let timer = null;
  if (timeoutMs > 0 && typeof AbortController !== 'undefined') {
    const ac = new AbortController();
    opt.signal = ac.signal;
    timer = setTimeout(() => ac.abort(), timeoutMs);
  }
  let r;
  try {
    r = await fetch('/api/' + path, opt);
  } catch (e) {
    if (e && e.name === 'AbortError') {
      const te = new Error(t('err_network'));
      te.code = 'network';
      throw te;
    }
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!r.ok) {
    const e = new Error((data && data.error) || text || r.statusText);
    e.code = data && data.code;
    throw e;
  }
  return data;
}

let toastTimer = null;
function toast(msg, isError) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast' + (isError ? ' error' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3800);
}
const showError = e => toast(errText(e.code, e.message), true);

/* ---------------- state ---------------- */
const S = {
  restore: { full: true, variant: '', confirm: false, logOpen: false },
  server: null,
  catalog: null,
  catalogKey: '',
  catalogLoading: false,
  catalogError: '',
  byId: new Map(),
  bySlug: new Map(),
  view: { cat: 'all', tab: 'all', device: 'all', q: '', sort: 'newest' },
  list: { key: '', plays: [], total: 0, hasMore: false, loading: false, error: '', seq: 0 },
  limit: 60,
  detail: { slug: null, img: 0, tab: 'intro', loading: false, error: '' },
  search: { q: '', tab: 'hot', matches: null, matchesQ: '', loading: false, seq: 0 },
  modal: null, // 'sync' | 'flash' | 'move' | 'search'
  flash: { mode: 'play', slug: null, path: '', label: '', agree: false, ports: null, port: '', scanning: false, scanTimer: null },
  pendingDir: '',
  checking: false,
  appUpdate: { checking: false, checked: false, data: null, error: '', promptedVersion: '' },
  advanced: localStorage.getItem('plays-advanced') === '1',
  versionTaps: [],
};

function resolveLang() {
  const pref = S.server ? S.server.language : 'auto';
  if (pref === 'zh' || pref === 'en') return pref;
  if (S.server && S.server.systemLanguage) return S.server.systemLanguage;
  return (navigator.language || 'zh').toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

function isOnlineCatalog() {
  return !!(S.catalog && S.catalog.online);
}

function isDefaultView(v = S.view) {
  return v.cat === 'all' && v.tab === 'all' && (!v.device || v.device === 'all') && !(v.q || '').trim() && (!v.sort || v.sort === 'newest');
}

function viewListKey(v = S.view) {
  return [(S.catalog && S.catalog.origin) || '', v.cat, v.tab, v.device || 'all', (v.q || '').trim(), v.sort || 'newest'].join('|');
}

function indexPlays(list) {
  if (!Array.isArray(list)) return;
  for (const p of list) {
    if (!p) continue;
    if (p.id) S.byId.set(p.id, p);
    if (p.slug) S.bySlug.set(p.slug, p);
  }
}

function seedDefaultOnlineList() {
  if (!isOnlineCatalog()) return;
  const plays = (S.catalog.plays || []).slice();
  S.list = {
    key: viewListKey({ cat: 'all', tab: 'all', device: 'all', q: '', sort: 'newest' }),
    plays,
    total: S.catalog.total || plays.length,
    hasMore: !!S.catalog.hasMore,
    loading: false,
    error: '',
    seq: S.list.seq + 1,
  };
}

function onlineQueryString(v, offset, limit = 30) {
  const p = new URLSearchParams();
  p.set('limit', String(limit));
  p.set('offset', String(offset));
  if (v.cat && v.cat !== 'all') {
    if (v.cat.startsWith('topic:')) {
      const key = v.cat.slice(6);
      const topic = topicsList().find(x => x.key === key);
      p.set('tag', (topic && topic.tag) || key);
    } else {
      p.set('category', v.cat);
    }
  }
  if (v.tab && v.tab !== 'all') {
    const topic = topicsList().find(x => x.key === v.tab);
    p.set('tag', (topic && topic.tag) || ('entry:' + v.tab));
  }
  if (v.device && v.device !== 'all') p.set('device', v.device);
  if (v.q && v.q.trim()) p.set('q', v.q.trim());
  if (v.sort && v.sort !== 'newest') p.set('sort', v.sort);
  return p.toString();
}

async function loadOnlinePage(append = false) {
  if (!isOnlineCatalog()) return;
  const v = { ...S.view };
  const key = viewListKey(v);
  if (!append && isDefaultView(v) && Array.isArray(S.catalog.plays) && S.catalog.plays.length) {
    seedDefaultOnlineList();
    updateOnlineGridDOM();
    return;
  }
  if (append && (S.list.loading || !S.list.hasMore || S.list.key !== key)) return;
  const seq = ++S.list.seq;
  const offset = append ? S.list.plays.length : 0;
  if (!append) {
    S.list = { key, plays: [], total: 0, hasMore: false, loading: true, error: '', seq };
  } else {
    S.list.loading = true;
    S.list.error = '';
  }
  updateOnlineGridDOM();
  try {
    const page = await api('plays?' + onlineQueryString(v, offset, 30), undefined, 25000);
    if (S.list.seq !== seq) return;
    const incoming = Array.isArray(page && page.plays) ? page.plays : [];
    indexPlays(incoming);
    let nextPlays;
    if (append) {
      const seen = new Set(S.list.plays.map(x => x.id));
      nextPlays = S.list.plays.concat(incoming.filter(x => !seen.has(x.id)));
    } else {
      nextPlays = incoming;
    }
    S.list = {
      key,
      plays: nextPlays,
      total: (page && typeof page.total === 'number') ? page.total : nextPlays.length,
      hasMore: !!(page && page.hasMore) && incoming.length > 0,
      loading: false,
      error: '',
      seq,
    };
  } catch (e) {
    if (S.list.seq !== seq) return;
    S.list.loading = false;
    S.list.error = (e && e.message) || t('err_network');
  }
  updateOnlineGridDOM();
}

function updateOnlineGridDOM() {
  const wrap = $('#grid-wrap');
  if (!wrap) return;
  wrap.innerHTML = renderGrid(currentPlaysList());
  const line = $('.result-line');
  if (line) {
    const total = isOnlineCatalog() ? (S.list.loading && !S.list.plays.length ? '' : t('results', S.list.total)) : t('results', filtered().length);
    line.textContent = total;
  }
  setupSentinel();
}

function ensureOnlineList() {
  if (!isOnlineCatalog()) return;
  const key = viewListKey(S.view);
  if (S.list.key === key) return;
  if (isDefaultView(S.view)) {
    seedDefaultOnlineList();
    return;
  }
  loadOnlinePage(false);
}

async function ensurePlayDetail(slug) {
  if (!slug || S.bySlug.get(slug)) return;
  S.detail.loading = true;
  S.detail.error = '';
  renderModal();
  try {
    const p = await api('play?slug=' + encodeURIComponent(slug), undefined, 20000);
    if (p && p.slug) {
      indexPlays([p]);
      if (S.detail.slug === slug) {
        S.detail.loading = false;
        recordView(p);
        renderModal();
      }
    }
  } catch (e) {
    if (S.detail.slug === slug) {
      S.detail.loading = false;
      S.detail.error = (e && e.message) || t('err_network');
      renderModal();
    }
  }
}

async function loadCatalog(forceRefresh = false) {
  S.catalogLoading = true;
  S.catalogError = '';
  try {
    S.catalog = await api(forceRefresh ? 'catalog?refresh=1' : 'catalog', undefined, 25000);
  } catch (e) {
    if (!forceRefresh && !S.catalog) S.catalog = null;
    S.catalogError = (e && e.message) || t('err_network');
  } finally {
    S.catalogLoading = false;
  }
  S.byId = new Map();
  S.bySlug = new Map();
  S.list = { key: '', plays: [], total: 0, hasMore: false, loading: false, error: '', seq: S.list.seq + 1 };
  if (S.catalog) {
    indexPlays(S.catalog.plays);
    indexPlays(S.catalog.featured);
    indexPlays(S.catalog.ranking);
    if (isOnlineCatalog() && isDefaultView(S.view)) seedDefaultOnlineList();
  }
}

function catalogKey(st) {
  const l = st.library;
  return [st.origin || '', l.dir, l.hasIndex, l.syncedAt || ''].join('|');
}

/* ---------------- routing ---------------- */
function parseRoute() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, query] = h.split('?');
  const params = new URLSearchParams(query || '');
  if (path.startsWith('/play/')) return { name: 'library', play: decodeURIComponent(path.slice(6)), params };
  if (path === '/motion' || path.startsWith('/motion/')) return { name: 'motion', game: path.length > 8 ? decodeURIComponent(path.slice(8)) : '', params };
  if (path === '/settings') return { name: 'settings', params };
  if (path === '/device' || path.startsWith('/device/')) return { name: 'device', sub: path.slice(8), params };
  if (path === '/restore') return { name: 'tools', tool: 'restore', params };
  if (path === '/tools' || path.startsWith('/tools/')) return { name: 'tools', tool: path.slice(7), params };
  if (path === '/me' || path.startsWith('/me/')) return { name: 'me', list: path.slice(4), params };
  return { name: 'library', params };
}

function libraryHash(v = S.view) {
  const p = new URLSearchParams();
  if (v.cat !== 'all') p.set('cat', v.cat);
  if (v.tab !== 'all') p.set('tab', v.tab);
  if (v.device && v.device !== 'all') p.set('device', v.device);
  if (v.q) p.set('q', v.q);
  if (v.sort !== 'newest') p.set('sort', v.sort);
  const s = p.toString();
  return '#/' + (s ? '?' + s : '');
}

function applyRoute() {
  const r = parseRoute();
  if (r.name === 'library') {
    if (!r.play) {
      S.view = {
        cat: r.params.get('cat') || 'all',
        tab: r.params.get('tab') || 'all',
        device: r.params.get('device') || 'all',
        q: r.params.get('q') || '',
        sort: r.params.get('sort') || 'newest',
      };
    }
    if (r.play !== S.detail.slug) {
      S.detail = { slug: r.play || null, img: 0, tab: 'intro', loading: false, error: '' };
      if (r.play) {
        if (S.bySlug.get(r.play)) recordView(S.bySlug.get(r.play));
        else if (S.server) ensurePlayDetail(r.play);
      }
    }
  } else {
    S.detail.slug = null;
  }
  if (r.name === 'library' && isOnlineCatalog()) ensureOnlineList();
  render();
}

/* ---------------- rendering: shell ---------------- */
function renderTop() {
  const r = parseRoute();
  const isDevice = r.name === 'device' || r.name === 'tools';
  const isPlays = r.name === 'library';
  const isMotion = r.name === 'motion';
  const isMe = r.name === 'me' || r.name === 'settings';
  const hasUpdate = !!(S.appUpdate.data && S.appUpdate.data.available);
  const searchOpen = S.modal === 'search';
  const activeQ = (S.view && S.view.q || '').trim();
  $('#topnav').innerHTML = `
    <a href="#/device" class="${isDevice ? 'active' : ''}">${deviceIconSvg(18, isDevice)}<span>${t('nav_device')}</span></a>
    <a href="${libraryHash()}" class="${isPlays ? 'active' : ''}">${playsIconSvg(18, isPlays)}<span>${t('nav_plays')}</span></a>
    <a href="#/motion" class="${isMotion ? 'active' : ''}">${motionIconSvg(18, isMotion)}<span>${t('nav_motion')}</span></a>
    <button type="button" class="nav-search${searchOpen || activeQ ? ' active' : ''}" data-action="open-search" aria-label="${esc(t('nav_search'))}">${searchIconSvg(18)}<span>${activeQ ? esc(activeQ) : t('nav_search')}</span></button>
    <a href="#/me" class="${isMe ? 'active' : ''}">${meIconSvg(18, isMe)}<span>${t('nav_me')}</span>${hasUpdate ? '<span class="nav-dot"></span>' : ''}</a>`;
  renderTopRight();
}

function renderTopRight() {
  const st = S.server;
  if (!st) return;
  let pill = '';
  const sy = st.sync;
  const au = S.appUpdate && S.appUpdate.data;
  if (sy.running) {
    const pct = sy.total ? Math.round((sy.done / sy.total) * 100) : 0;
    const wait = countdown(sy.throttledUntil);
    const label = sy.kind === 'move' ? t('moving_pill') : wait ? `${t('pill_wait')} ${wait}` : sy.phase === 'firmware' ? `${t('pill_firmware')} ${sy.firmwareDone}/${sy.firmwareTotal}` : `${t('sync_pill')} ${pct}%`;
    pill = `<button class="pill ${wait ? 'amber' : 'green'}" data-action="open-sync"><span class="dot"></span>${label}<span class="mini-bar"><i data-w="${pct}"></i></span></button>`;
  } else if (au && au.available && au.latestVersion) {
    pill = `<button type="button" class="pill green" data-action="open-app-update-modal"><span class="dot"></span>${esc(t('app_update_pill', au.latestVersion))}</button>`;
  }
  $('#topright').innerHTML = pill;
  applyWidths($('#topright'));
}

function applyWidths(root) {
  root.querySelectorAll('[data-w]').forEach(el => { el.style.width = Math.max(0, Math.min(100, Number(el.dataset.w))) + '%'; });
}

let renderedRoute = '';
function render() {
  if (!S.server) return;
  lang = resolveLang();
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  document.title = 'AI Passport';
  renderTop();
  const r = parseRoute();
  const lib = S.server.library;
  const app = $('#app');
  if (r.name !== 'motion' && typeof window.MotionZoneUI === 'object' && window.MotionZoneUI && typeof window.MotionZoneUI.cleanup === 'function') {
    window.MotionZoneUI.cleanup();
  }
  if (r.name === 'motion') {
    app.innerHTML = typeof window.MotionZoneUI === 'object' && window.MotionZoneUI ? window.MotionZoneUI.render(r) : '';
  } else if (r.name === 'settings') {
    app.innerHTML = renderSettings();
  } else if (r.name === 'device') {
    app.innerHTML = r.sub ? renderBleDevice(r.sub) : renderDevice();
  } else if (r.name === 'tools') {
    app.innerHTML = renderTools();
  } else if (r.name === 'me') {
    app.innerHTML = renderMe();
  } else if (!S.catalog) {
    app.innerHTML = S.catalogLoading
      ? `<div class="center-page"><div class="welcome"><div class="searching"><span class="spinner"></span>${t('online_loading')}</div></div></div>`
      : renderOnlineError();
  } else {
    const y = window.scrollY;
    app.innerHTML = renderLibrary();
    setupSentinel();
    if (renderedRoute === location.hash) window.scrollTo(0, y);
  }
  renderedRoute = location.hash;
  applyWidths(app);
  renderModal();
  if (r.name === 'motion' && typeof window.MotionZoneUI === 'object' && window.MotionZoneUI && typeof window.MotionZoneUI.afterRender === 'function') {
    window.MotionZoneUI.afterRender();
  }
  if (r.name === 'settings') refreshUsage();
  if (typeof watchUsb === 'function') watchUsb((r.name === 'device' && !r.sub) || r.name === 'tools');
  if (typeof bleAfterRender === 'function') bleAfterRender();
}

/* ---------------- online fallback ---------------- */
function renderOnlineError() {
  return `<div class="center-page"><div class="welcome">
    <img class="logo" src="/logo.svg" alt="">
    <h1>${t('online_err_title')}</h1>
    <p>${t('online_err_sub')}</p>
    ${S.catalogError ? `<div class="notice red">${esc(S.catalogError)}</div><div class="sp16"></div>` : ''}
    <div class="actions">
      <button class="btn primary" data-action="refresh-catalog">${t('retry')}</button>
      <a class="btn ghost" href="#/settings">${t('open_settings')}</a>
    </div>
  </div></div>`;
}

/* ---------------- library ---------------- */
function topicsList() { return (S.catalog && S.catalog.topics) || []; }
function tabTopics() { return topicsList().filter(x => x.key !== 'must-play'); }

/** Motion Edition (P-20) classification with keyword fallback for older cached indexes. */
function isMotionOnly(p) {
  if (!p) return false;
  if (p.motionOnly) return true;
  const devs = p.supportedDevices || [];
  if (devs.length) {
    const hasMotion = devs.some(x => /^(p20|motion)$/i.test(x));
    const hasStd = devs.some(x => /^(p10|standard)$/i.test(x));
    return hasMotion && !hasStd;
  }
  const hay = [p.title && p.title.zh, p.title && p.title.en, p.description && p.description.zh, p.description && p.description.en, ...(p.tags || [])].join(' ').toLowerCase();
  return hay.includes('motion') || hay.includes('p-20') || hay.includes('p20') || hay.includes('体感') || hay.includes('陀螺仪');
}

function matchesDevice(p, filter) {
  if (!filter || filter === 'all') return true;
  const devs = p.supportedDevices || [];
  if (filter === 'motion') {
    if (p.motionOnly) return true;
    if (devs.length) return devs.some(x => /^(p20|motion)$/i.test(x));
    return isMotionOnly(p);
  }
  if (filter === 'standard') {
    if (isMotionOnly(p)) return false;
    return !devs.length || devs.some(x => /^(p10|standard)$/i.test(x));
  }
  return true;
}

const CAT_EN_OVERRIDE = {
  games: 'Games', productivity: 'Productivity', information: 'Info & Displays',
  learning: 'Learn & Create', media: 'Music & Visuals', social: 'Events & Social', developer: 'Experiments',
};

function filtered() {
  const v = S.view;
  let list = S.catalog.plays;
  if (v.cat !== 'all') {
    const topic = topicsList().find(x => 'topic:' + x.key === v.cat);
    if (topic) { const ids = new Set(topic.ids); list = list.filter(p => ids.has(p.id)); }
    else list = list.filter(p => p.category === v.cat);
  }
  if (v.tab !== 'all') {
    const topic = topicsList().find(x => x.key === v.tab);
    if (topic) { const ids = new Set(topic.ids); list = list.filter(p => ids.has(p.id)); }
  }
  if (v.device && v.device !== 'all') {
    list = list.filter(p => matchesDevice(p, v.device));
  }
  if (v.q.trim()) {
    const terms = v.q.trim().toLowerCase().split(/\s+/);
    list = list.filter(p => {
      const hay = [p.title.zh, p.title.en, p.description.zh, p.description.en, p.author.name, p.slug].join(' ').toLowerCase();
      return terms.every(x => hay.includes(x));
    });
  }
  const key = { downloads: 'downloads', hearts: 'hearts', comments: 'comments' }[v.sort];
  list = list.slice();
  if (key) list.sort((a, b) => b[key] - a[key] || b.id - a.id);
  else list.sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || '') || b.id - a.id);
  // Removed plays go last.
  list.sort((a, b) => (a.removed === b.removed ? 0 : a.removed ? 1 : -1));
  return list;
}

function categoryName(key) {
  if (lang === 'en' && CAT_EN_OVERRIDE[key]) return CAT_EN_OVERRIDE[key];
  const c = S.catalog.categories.find(x => x.key === key);
  return c ? pick(c.name) : key;
}

function authorAvatarHtml(author, sizeClass = 'card-av') {
  const name = (author && author.name) || '';
  if (author && author.avatar) return `<img class="${sizeClass}" src="${media(author.avatar)}" alt="" loading="lazy">`;
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  const tone = Math.abs(hash) % 6;
  const ch = (Array.from(name.trim())[0] || 'A').toUpperCase();
  return `<span class="${sizeClass} av-t${tone}">${esc(ch)}</span>`;
}

function topicCount(x) {
  if (!x) return 0;
  if (typeof x.count === 'number' && x.count > 0) return x.count;
  return Array.isArray(x.ids) ? x.ids.length : 0;
}

function currentPlaysList() {
  if (isOnlineCatalog()) {
    ensureOnlineList();
    return S.list.plays || [];
  }
  return filtered();
}

function renderLibrary() {
  const v = S.view;
  const cats = S.catalog.categories;
  const listed = isOnlineCatalog()
    ? (S.catalog.total || S.catalog.plays.length)
    : S.catalog.plays.filter(p => !p.removed).length;
  const topicItems = topicsList().map(x => `<button class="nav-item ${v.cat === 'topic:' + x.key ? 'active' : ''}" data-action="cat" data-cat="topic:${esc(x.key)}"><i>${x.key === 'must-play' ? '★' : '#'}</i><span>${esc(pick(x.name))}</span><small>${topicCount(x)}</small></button>`).join('');
  const sidebar = `<aside class="sidebar">
    <h2>${t('sidebar_title')}</h2>
    <button class="nav-item ${v.cat === 'all' ? 'active' : ''}" data-action="cat" data-cat="all"><i>◎</i><span>${t('all_plays')}</span><small>${listed}</small></button>
    ${cats.map(c => `<button class="nav-item ${v.cat === c.key ? 'active' : ''}" data-action="cat" data-cat="${esc(c.key)}"><i>${esc(c.icon)}</i><span>${esc(categoryName(c.key))}</span><small>${c.count}</small></button>`).join('')}
    ${topicItems ? `<h3>${t('topics')}</h3>${topicItems}` : ''}
  </aside>`;

  const showFeatured = v.cat === 'all' && v.tab === 'all' && (!v.device || v.device === 'all') && !v.q;
  const list = currentPlaysList();
  const resultCount = isOnlineCatalog() ? S.list.total : list.length;
  const tabs = tabTopics();
  const st = S.server;
  let banner = '';
  if (st.sync.running && st.sync.phase === 'firmware') banner = `<div class="banner green"><p>${t('browse_while')}</p><button class="btn soft small" data-action="open-sync">${t('sync_title')}</button></div>`;

  const devFilter = `<div class="segmented device-filter">${['all', 'motion', 'standard'].map(k => `<button class="${(v.device || 'all') === k ? 'active' : ''}" data-action="device-filter" data-device="${k}">${t('dev_filter_' + k)}</button>`).join('')}</div>`;
  const refreshBtn = !st.library.hasIndex ? `<button class="btn ghost small" data-action="refresh-catalog" ${S.catalogLoading ? 'disabled' : ''}>↻ ${t('refresh_online')}</button>` : '';
  const activeSearchChip = v.q.trim()
    ? `<div class="active-search-pill"><button type="button" class="active-search-text" data-action="open-search">${ICON.search}<span>${esc(t('hs_active', v.q.trim()))}</span></button><button type="button" class="active-search-clear" data-action="clear-search-filter" aria-label="${esc(t('hs_clear_filter'))}">×</button></div>`
    : '';
  const hasFilter = v.cat !== 'all' || v.tab !== 'all' || (v.device && v.device !== 'all') || v.q;
  return `<div class="library">${sidebar}<section class="content">
    ${banner}
    <div class="page-head"><div>
      <h1>${t('hero_title')} <small><b>${listed}</b> ${t('hero_count')}</small></h1>
      <p>${t('hero_sub')}</p></div>${refreshBtn}
    </div>
    ${showFeatured ? renderFeatured() : ''}
    ${tabs.length ? `<div class="tabs"><button class="${v.tab === 'all' ? 'active' : ''}" data-action="tab" data-tab="all">${t('tab_all')}</button>${tabs.map(x => `<button class="${v.tab === x.key ? 'active' : ''}" data-action="tab" data-tab="${esc(x.key)}">${esc(pick(x.name))}<small>${topicCount(x)}</small></button>`).join('')}</div>` : ''}
    <div class="filters">
      <div class="filter-left">${activeSearchChip}${devFilter}</div>
      <div class="filter-right"><div class="segmented">${['newest', 'downloads', 'hearts', 'comments'].map(k => `<button class="${v.sort === k ? 'active' : ''}" data-action="sort" data-sort="${k}">${t('sort_' + k)}</button>`).join('')}</div></div>
    </div>
    ${hasFilter ? `<div class="result-line">${isOnlineCatalog() && S.list.loading && !list.length ? '' : t('results', resultCount)}</div>` : ''}
    <div id="grid-wrap">${renderGrid(list)}</div>
  </section></div>`;
}

/** The featured row: the site's recommendations, topped up from "must play". */
function featuredPlays() {
  if (S.catalog && Array.isArray(S.catalog.featured) && S.catalog.featured.length) {
    return S.catalog.featured.filter(p => p && !p.removed).slice(0, 12);
  }
  const ids = (S.catalog && S.catalog.recommendations) || [];
  let plays = ids.map(id => S.byId.get(id)).filter(p => p && !p.removed);
  if (plays.length < 4) {
    const must = topicsList().find(x => x.key === 'must-play');
    if (must && Array.isArray(must.ids)) plays = plays.concat(must.ids.map(id => S.byId.get(id)).filter(p => p && !p.removed && !plays.includes(p)));
  }
  return plays.slice(0, 12);
}

function renderFeatured() {
  const plays = featuredPlays();
  if (!plays.length) return '';
  return `<section class="featured">
    <div class="section-title"><div><div class="section-kicker">${t('featured_kicker')}</div><h2>${t('featured')}</h2></div><div class="rail-nav"><button class="round" data-action="rail" data-dir="-1" aria-label="prev">${ICON.left}</button><button class="round" data-action="rail" data-dir="1" aria-label="next">${ICON.right}</button></div></div>
    <div class="rail" id="rail">${plays.map(p => `
      <article class="feature-card" data-action="open-play" data-slug="${esc(p.slug)}">
        <div class="feature-media"><span class="badge">${t('featured_badge')}</span>${isMotionOnly(p) ? `<span class="badge motion-badge">${t('motion_badge')}</span>` : ''}${p.thumb || p.cover ? `<img src="${media(p.thumb || p.cover)}" alt="" loading="lazy">` : ''}</div>
        <div class="feature-body">
          <h3>${esc(pick(p.title))}</h3>
          <div class="meta">${esc(p.author.name)} · ${esc(categoryName(p.category))}</div>
          <p>${esc(pick(p.description))}</p>
          <div class="row">${installButton(p)}</div>
        </div>
      </article>`).join('')}</div>
  </section>`;
}

function installButton(p, large) {
  const size = large ? 'large' : 'small';
  if (!p.ready && !p.downloadable) return `<button class="btn ${size} install-btn" data-install="${esc(p.slug)}" disabled>${t('no_fw_btn')}</button>`;
  const cls = p.ready ? 'btn soft' : 'btn';
  const tip = p.ready ? '' : ` title="${esc(t('not_ready'))}"`;
  return `<button class="${cls} ${size} install-btn" data-install="${esc(p.slug)}" data-action="flash" data-slug="${esc(p.slug)}"${tip}>${large ? t('flash_device') : t('install')} ${ICON.download}</button>`;
}

// Firmware finished in the background: refresh only the affected buttons.
async function refreshReady() {
  try {
    const r = await api('ready');
    const changed = [];
    for (const slug of r.slugs) {
      const p = S.bySlug.get(slug);
      if (p && !p.ready) { p.ready = true; changed.push(p); }
    }
    for (const p of changed) {
      document.querySelectorAll(`[data-install="${CSS.escape(p.slug)}"]`).forEach(btn => {
        btn.outerHTML = installButton(p, btn.classList.contains('large'));
      });
    }
  } catch { /* ignore */ }
}

function renderCard(p) {
  const upd = updatedLabel(p);
  const motion = isMotionOnly(p);
  return `<article class="card" data-action="open-play" data-slug="${esc(p.slug)}">
    <div class="thumb">${p.thumb || p.cover ? `<img src="${media(p.thumb || p.cover)}" alt="" loading="lazy">` : ''}</div>
    <div class="card-body">
      <div class="card-top"><div class="card-chips">${p.removed ? `<span class="chip red">${t('removed')}</span>` : `<span class="chip">${esc(categoryName(p.category))}</span>`}${motion ? `<span class="chip cyan">${t('motion_badge')}</span>` : ''}</div>${upd ? `<span class="updated">↻ ${upd}</span>` : ''}</div>
      <h3 title="${esc(pick(p.title))}">${esc(pick(p.title))}</h3>
      <p>${esc(pick(p.description))}</p>
      <div class="card-author">${authorAvatarHtml(p.author)}<span>${esc(p.author.name)}</span></div>
    </div>
    <div class="card-foot">
      <div class="stats"><span>${ICON.download}${fmtNum(p.downloads)}</span><span>${ICON.heart}${fmtNum(p.hearts)}</span><span>${ICON.chat}${fmtNum(p.comments)}</span></div>
      ${installButton(p)}
    </div>
  </article>`;
}

function renderGrid(list) {
  if (isOnlineCatalog()) {
    if (!list.length) {
      if (S.list.loading) return `<div class="searching"><span class="spinner"></span>${t('online_loading')}</div>`;
      if (S.list.error) return `<div class="empty"><h3>${t('online_err_title')}</h3><p>${esc(S.list.error)}</p><div class="sp16"></div><button class="btn primary small" data-action="retry-page">${t('retry')}</button></div>`;
      return `<div class="empty"><h3>${t('empty_title')}</h3><p>${t('empty_sub')}</p></div>`;
    }
    const more = S.list.loading
      ? `<div class="searching"><span class="spinner"></span>${t('online_loading')}</div>`
      : S.list.hasMore
        ? '<div class="sentinel" id="sentinel"></div>'
        : '';
    return `<div class="grid" id="grid">${list.map(renderCard).join('')}</div>${more}`;
  }
  if (!list.length) return `<div class="empty"><h3>${t('empty_title')}</h3><p>${t('empty_sub')}</p></div>`;
  return `<div class="grid" id="grid">${list.slice(0, S.limit).map(renderCard).join('')}</div>${list.length > S.limit ? '<div class="sentinel" id="sentinel"></div>' : ''}`;
}

let observer = null;
function setupSentinel() {
  if (observer) observer.disconnect();
  const el = $('#sentinel');
  if (!el) return;
  observer = new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting)) {
      if (isOnlineCatalog()) {
        loadOnlinePage(true);
      } else {
        S.limit += 60;
        $('#grid-wrap').innerHTML = renderGrid(filtered());
        setupSentinel();
      }
    }
  }, { rootMargin: '600px' });
  observer.observe(el);
}

function refreshGrid() {
  if (isOnlineCatalog()) {
    loadOnlinePage(false);
    return;
  }
  S.limit = 60;
  const wrap = $('#grid-wrap');
  if (!wrap) return render();
  const list = filtered();
  wrap.innerHTML = renderGrid(list);
  const line = $('.result-line');
  if (line) line.textContent = t('results', list.length);
  setupSentinel();
}

/* ---------------- markdown-ish text ---------------- */
function prose(text) {
  if (!text || !text.trim()) return `<p class="muted">${t('nothing_here')}</p>`;
  const lines = esc(text.replace(/\r\n?/g, '\n')).split('\n');
  let html = '';
  let list = null;
  let para = [];
  const inline = s => s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
  const flushPara = () => { if (para.length) { html += `<p>${para.map(inline).join('<br>')}</p>`; para = []; } };
  const flushList = () => { if (list) { html += `<${list.tag}>${list.items.map(i => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`; list = null; } };
  for (const raw of lines) {
    const line = raw.trim();
    let m;
    if (!line) { flushPara(); flushList(); continue; }
    if ((m = line.match(/^#{1,6}\s+(.*)$/)) || (m = line.match(/^【(.+)】$/))) { flushPara(); flushList(); html += `<h4>${inline(m[1])}</h4>`; continue; }
    if ((m = line.match(/^(?:[-*•·]|&#39;)\s+(.*)$/))) { flushPara(); if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; } list.items.push(m[1]); continue; }
    if ((m = line.match(/^\d+[.)、]\s*(.*)$/))) { flushPara(); if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] }; } list.items.push(m[1]); continue; }
    flushList();
    para.push(line);
  }
  flushPara(); flushList();
  return html;
}

/* ---------------- detail modal ---------------- */
function renderDetail() {
  const p = S.bySlug.get(S.detail.slug);
  if (!p) {
    if (S.detail.loading) {
      return `<div class="overlay" data-action="overlay"><div class="modal narrow" role="dialog" aria-modal="true">
        <div class="modal-head"><h2>${t('detail_title')}</h2><button class="close" data-action="close-detail" aria-label="close">${ICON.close}</button></div>
        <div class="modal-body"><div class="searching"><span class="spinner"></span>${t('online_loading')}</div></div>
      </div></div>`;
    }
    if (S.detail.error) {
      return `<div class="overlay" data-action="overlay"><div class="modal narrow" role="dialog" aria-modal="true">
        <div class="modal-head"><h2>${t('detail_title')}</h2><button class="close" data-action="close-detail" aria-label="close">${ICON.close}</button></div>
        <div class="modal-body"><div class="notice red">${esc(S.detail.error)}</div></div>
      </div></div>`;
    }
    return '';
  }
  const images = p.gallery.length ? p.gallery : [p.cover || p.thumb].filter(Boolean);
  const idx = Math.min(S.detail.img, Math.max(0, images.length - 1));
  const tabBody = { intro: pick(p.description), usage: pick(p.instructions), changelog: pick(p.changelog) }[S.detail.tab];
  if (!C.eng[p.slug]) queueMicrotask(() => loadEngagement(p));
  if (S.detail.tab === 'comments' && !C.comments[p.slug]) queueMicrotask(() => loadComments(p.slug));
  const reveal = S.server.platform === 'windows' ? t('reveal_win') : t('open_folder');
  return `<div class="overlay" data-action="overlay"><div class="modal" role="dialog" aria-modal="true">
    <div class="modal-head"><h2>${t('detail_title')}</h2><button class="close" data-action="close-detail" aria-label="close">${ICON.close}</button></div>
    <div class="modal-body"><div class="detail">
      <div>
        <div class="detail-author">${authorAvatarHtml(p.author, 'avatar')}${esc(p.author.name)}</div>
        <div class="gallery-main">
          ${images.length ? `<img src="${media(images[idx])}" alt="">` : ''}
          ${images.length > 1 ? `<button class="round prev" data-action="img" data-i="${(idx - 1 + images.length) % images.length}">${ICON.left}</button><button class="round next" data-action="img" data-i="${(idx + 1) % images.length}">${ICON.right}</button><span class="gallery-count">${idx + 1} / ${images.length}</span>` : ''}
        </div>
        ${images.length > 1 ? `<div class="gallery-thumbs">${images.map((src, i) => `<button class="${i === idx ? 'active' : ''}" data-action="img" data-i="${i}"><img src="${media(src)}" alt="" loading="lazy"></button>`).join('')}</div>` : ''}
      </div>
      <div>
        <div class="detail-title-row"><h1>${esc(pick(p.title))}</h1>${isMotionOnly(p) ? `<span class="chip cyan">${t('motion_only')}</span>` : ''}</div>
        <div class="install-box">
          <div class="install-row">${installButton(p, true)}${wirelessButton(p)}
            <button class="btn ghost small" data-action="reveal-play" data-slug="${esc(p.slug)}">${reveal}</button>
            <button class="btn ghost small" data-action="open-web" data-slug="${esc(p.slug)}">${t('open_web')} ↗</button>
          </div>
          <p class="hint">${p.removed ? t('removed_note') : p.ready ? t('flash_hint') : t('no_firmware')}</p>
          <hr>
          <div class="stats" data-eng>${engagementButtons(p)}</div>
          <div class="sp8"></div>
          <div class="fw-meta">${t('firmware')} · ${fmtBytes(p.firmware.size)} · SHA-256 ${esc((p.firmware.sha256 || '').slice(0, 16))}… · ${esc(categoryName(p.category))}</div>
        </div>
        <div class="tabs detail-tabs">${['intro', 'usage', 'changelog', 'comments'].map(k => `<button class="${S.detail.tab === k ? 'active' : ''}" data-action="detail-tab" data-tab="${k}">${t('tab_' + k)}${k === 'comments' && p.comments ? `<small>${fmtNum(p.comments)}</small>` : ''}</button>`).join('')}</div>
        ${S.detail.tab === 'comments' ? commentsBody(p.slug) : `<div class="prose">${prose(tabBody)}</div>`}
      </div>
    </div></div>
  </div></div>`;
}

/* ---------------- sync ---------------- */
function syncBody() {
  const sy = S.server.sync;
  const title = sy.running ? (sy.kind === 'move' ? t('move_title') : t('sync_running')) : sy.phase === 'done' ? t('sync_done') : sy.phase === 'failed' ? t('sync_failed') : sy.phase === 'cancelled' ? t('sync_cancelled') : t('sync_title');
  const pct = sy.kind === 'move' && sy.bytesTotal ? Math.round((sy.bytesDone / sy.bytesTotal) * 100) : sy.total ? Math.round((sy.done / sy.total) * 100) : 0;
  const phase = sy.running ? t('phase_' + sy.phase) : sy.phase === 'done' ? [t('added', sy.added), t('updated', sy.updated), sy.removed ? t('removed_n', sy.removed) : ''].filter(Boolean).join(' · ') : '';
  const wait = sy.running ? countdown(sy.throttledUntil) : '';
  const showCounts = sy.kind === 'move' || ['catalog', 'firmware', 'done', 'cancelled', 'failed'].includes(sy.phase);
  const failures = (sy.failures || []).map(f => `<div><b>${esc(pick(f.title) || f.slug)}</b><span title="${esc(f.error)}">${esc(f.error)}</span></div>`).join('');
  let buttons;
  if (sy.running) buttons = `${S.modal === 'sync' ? `<button class="btn ghost" data-action="close-modal">${t('run_in_bg')}</button>` : ''}<button class="btn danger" data-action="cancel-sync">${t('stop')}</button>`;
  else if (sy.failed > 0 || sy.phase === 'cancelled' || sy.phase === 'failed') buttons = `<button class="btn" data-action="close-modal">${t('close')}</button><button class="btn primary" data-action="start-sync">${sy.failed > 0 ? t('retry_failed') : t('continue_update')}</button>`;
  else buttons = `<button class="btn primary" data-action="close-modal">${t('done')}</button>`;
  return `<h2>${title}</h2><p class="phase">${esc(phase)}</p>
    <div class="big-progress"><i data-w="${pct}"></i></div>
    <div class="progress-meta"><span>${sy.kind === 'move' ? fmtBytes(sy.bytesDone) + ' / ' + fmtBytes(sy.bytesTotal) : sy.done + ' / ' + (sy.total || '—')}</span><span>${pct}%</span></div>
    ${wait ? `<div class="notice">${t('throttled', wait)}</div>` : ''}
    ${sy.running && sy.phase === 'firmware' ? `<p class="m-note">${t('browse_while')}</p>` : ''}
    <div class="counts" ${showCounts ? '' : 'hidden'}>
      <div><b>${sy.phase === 'firmware' || !sy.running ? sy.firmwareDone + '/' + sy.firmwareTotal : sy.done}</b><span>${sy.phase === 'firmware' || !sy.running ? t('firmware') : t('done_count')}</span></div>
      <div><b>${sy.failed}</b><span>${t('failed_count')}</span></div>
      <div><b>${fmtBytes(sy.bytesDone)}</b><span>${t('downloaded')}</span></div>
      <div><b>${sy.running ? fmtBytes(sy.speed) + '/s' : '—'}</b><span>${t('speed')}</span></div>
    </div>
    <div class="current">${esc((sy.current || []).join(' · '))}</div>
    ${sy.phase === 'failed' ? `<div class="notice red">${esc(errText(sy.errorCode, sy.error))}</div>` : ''}
    ${failures ? `<div class="failures">${failures}</div>` : ''}
    <div class="modal-foot inline">${buttons}</div>`;
}

/* ---------------- flash ---------------- */
function fetchBody(p) {
  const fe = S.server.fetch || {};
  const err = S.flash.fetchError || (fe.slug === p.slug && fe.errorCode ? { code: fe.errorCode, message: fe.error } : null);
  let inner;
  let foot = `<button class="btn" data-action="close-modal">${t('cancel')}</button>`;
  if (err) {
    const wait = err.code === 'rate_limited' ? countdown(fe.throttledUntil) : '';
    inner = `<div class="notice red">${wait ? t('fetch_wait', wait) : esc(errText(err.code, err.message))}</div>`;
    foot += `<button class="btn primary" data-action="fetch-retry">${t('retry')}</button>`;
  } else {
    inner = `<div class="searching"><span class="spinner"></span>${S.server.sync.running ? t('fetch_queue') : t('fetch_title')}</div>`;
  }
  const title = p && S.server && p.slug === S.server.installer ? t('sec_installer') : pick(p.title);
  return `<div class="steps"><span class="on"></span><span></span><span></span></div>
    <p class="m-title"><b>${esc(title)}</b></p>
    <p class="m-sub">${t('firmware')} · ${fmtBytes(p.firmware.size)}</p>
    <div class="ports">${inner}</div>
    <div class="modal-foot inline">${foot}</div>`;
}

function requestFetch(slug) {
  S.flash.fetchError = null;
  api('firmware/fetch', { slug }).then(() => poll()).catch(e => { S.flash.fetchError = e; updateModal(); });
}

function flashBody() {
  const f = S.server.flash;
  const mode = S.flash.mode || 'play';
  const p = mode === 'play' ? S.bySlug.get(S.flash.slug) : null;
  const title = p ? esc(S.server && p.slug === S.server.installer ? t('sec_installer') : pick(p.title)) : esc(S.flash.label || '');
  if (p && !p.ready && (f.stage === 'idle' || f.slug !== S.flash.slug)) return fetchBody(p);
  if (f.stage === 'idle' || f.slug !== S.flash.slug) {
    const ports = S.flash.ports;
    let list;
    if (ports === null) list = `<div class="searching"><span class="spinner"></span>${t('searching')}</div>`;
    else if (!ports.length) list = `<div class="searching">${t('no_ports')}</div>`;
    else list = (ports.some(pt => pt.recommended || pt.conflict) ? '' : `<div class="notice">${t('no_passport')}</div>`) + ports.map(pt => `<label class="port ${!pt.conflict && S.flash.port === pt.path ? 'selected' : ''} ${pt.conflict ? 'conflict' : ''}"><input type="radio" name="port" value="${esc(pt.path)}" ${!pt.conflict && S.flash.port === pt.path ? 'checked' : ''} ${pt.conflict ? 'disabled' : ''} data-action="pick-port"><span><b>${esc(pt.conflict ? t('port_conflict') : pt.recommended ? t('port_recommended') : pt.label)}</b><small>${esc(pt.path)} · ${pt.vid.toString(16).padStart(4, '0')}:${pt.pid.toString(16).padStart(4, '0')}</small></span>${pt.recommended ? `<span class="chip">ESP32-C3</span>` : '<span></span>'}</label>`).join('');
    const ready = ports && ports.some(pt => pt.path === S.flash.port && !pt.conflict) && S.flash.agree && (mode !== 'file' || S.flash.path || !S.server.native);
    const installer = p && p.slug === S.server.installer ? `<div class="notice">${t('installer_warn')}</div>` : '';
    return `<div class="steps"><span class="on"></span><span></span><span></span></div>
      ${mode === 'play' ? `<p class="m-title"><b>${title}</b></p>` : flashTargetHead()}
      ${installer}
      <p class="m-sub">${t('step_connect')}</p>
      <div class="ports">${list}</div>
      ${ports && ports.some(pt => pt.conflict) ? `<div class="notice" role="alert">${t('port_conflict_help')}</div>` : ''}
      <label class="check mt10"><input type="checkbox" data-action="flash-agree" ${S.flash.agree ? 'checked' : ''}> ${t(mode === 'backup' ? 'flash_agree_backup' : 'flash_agree')}</label>
      <div class="notice">${t('flash_warn')}</div>
      <div class="modal-foot inline"><button class="btn ghost" data-action="scan-ports">${t('refresh')}</button><button class="btn" data-action="close-modal">${t('cancel')}</button><button class="btn primary" data-action="start-flash" ${ready ? '' : 'disabled'}>${t('start_flash')}</button></div>`;
  }
  const logs = f.logs && f.logs.length ? `<details class="log"><summary>${t('log')}</summary><pre>${esc(f.logs.join('\n'))}</pre></details>` : '';
  const info = f.chip ? `<dl class="kv"><dt>${t('chip')}</dt><dd>${esc(f.chip)}</dd><dt>${t('mac')}</dt><dd>${esc(f.mac)}</dd><dt>${t('flash_size')}</dt><dd>${esc(f.flash)}</dd></dl>` : '';
  if (f.stage === 'done') {
    return `<div class="steps"><span class="on"></span><span class="on"></span><span class="on"></span></div>
      <div class="result"><div class="icon">✓</div><h3>${t('flash_done')}</h3><p>${title} · ${t(f.restarted ? 'flash_done_sub' : 'flash_done_replug')}</p></div>${f.restarted ? '' : `<div class="notice">${t('flash_done_replug')}</div>`}${info}${cardidNote(f)}${logs}
      <div class="modal-foot inline"><button class="btn primary" data-action="close-modal">${t('done')}</button></div>`;
  }
  if (f.stage === 'failed') {
    return `<div class="steps"><span class="on"></span><span class="on"></span><span></span></div>
      <div class="result fail"><div class="icon">!</div><h3>${t('flash_failed')}</h3><p>${esc(errText(f.errorCode, f.error))}</p></div>${info}${cardidNote(f)}${logs}
      <p class="center-note"><a href="#/tools/restore" data-action="go-restore">${t('restore_link')}</a></p>
      <div class="modal-foot inline"><button class="btn" data-action="close-modal">${t('close')}</button><button class="btn primary" data-action="flash-retry">${t('retry')}</button></div>`;
  }
  const pct = f.stage === 'writing' || f.stage === 'verifying' ? f.percent : f.stage === 'resetting' ? 100 : 0;
  return `<div class="steps"><span class="on"></span><span class="on"></span><span></span></div>
    <p class="m-title"><b>${title}</b></p>
    <p class="m-sub">${t('stage_' + f.stage)}…</p>
    <div class="big-progress"><i data-w="${pct}"></i></div>
    <div class="progress-meta"><span>${esc(f.port || '')}</span><span>${pct}%</span></div>
    ${info}<div class="sp12"></div><div class="notice">${t('flash_warn')}</div>${logs}`;
}

function cardidNote(f) {
  if (!f.cardidOverwritten) return '';
  return `<div class="sp12"></div><div class="notice">${t('cardid_overwritten')} <button class="link" data-action="reveal-backup">${t('open_backup')}</button></div>`;
}

/* ---------------- factory restore ---------------- */
const RESTORE_STAGES = ['preparing', 'waiting', 'connecting', 'checking', 'downloading', 'backup', 'writing', 'verifying', 'cardid', 'resetting'];

function restoreState() {
  const f = S.server.flash;
  return f && f.kind === 'restore' ? f : { stage: 'idle', logs: [] };
}

function restoreMain() {
  const st = S.server;
  const f = restoreState();
  const logs = logBlock(f);
  const info = deviceInfo(f);
  const steps = `<ol class="restore-steps"><li><b>1</b>${t('restore_step1')}</li><li><b>2</b>${t('restore_step2')}</li></ol>`;
  if (st.flash.active && st.flash.kind !== 'restore') {
    return `${steps}<div class="notice">${busyText(st.flash.kind)}</div>`;
  }
  if (f.stage === 'idle' || f.stage === 'cancelled') {
    const head = f.stage === 'cancelled' ? `<h3>${t('r_cancelled')}</h3><p class="m-sub">${t('r_cancelled_sub')}</p>` : `<h3>${t('r_idle')}</h3><p class="m-sub">${t('r_idle_sub')}</p>`;
    const action = S.restore.confirm
      ? `<div class="notice">${t('restore_confirm')}</div><div class="buttons"><button class="btn ghost" data-action="restore-unconfirm">${t('cancel')}</button><button class="btn primary large" data-action="restore-go" ${st.worker ? '' : 'disabled'}>${t('restore_go')}</button></div>`
      : `<div class="buttons"><button class="btn primary large wide" data-action="restore-confirm" ${st.worker ? '' : 'disabled'}>${t('restore_start')}</button></div>`;
    return `${steps}<div class="restore-status">${head}</div>${st.worker ? '' : `<div class="notice red">${t('err_worker')}</div>`}${action}${logs}`;
  }
  if (f.stage === 'done') {
    let id = '';
    if (f.cardid === 'blank_ff' || f.cardid === 'blank_00') id = `<div class="notice">${t('r_blank_id')}</div>`;
    else if (f.cardid && f.cardid !== 'keys') id = `<div class="notice">${t('r_unknown_id')}</div>`;
    return `<div class="result"><div class="icon">✓</div><h3>${t('r_done')}</h3><p>${t(f.restarted ? 'r_done_sub' : 'r_done_replug')}</p></div>${f.restarted ? '' : `<div class="notice">${t('r_done_replug')}</div>`}${info}<div class="sp12"></div>${id}
      <div class="buttons"><button class="btn" data-action="reveal-session">${t('open_backup')}</button><button class="btn ghost" data-action="restore-reset">${t('restore_again')}</button></div>${logs}`;
  }
  if (f.stage === 'failed') {
    const serious = f.errorCode === 'cardid_changed';
    return `<div class="result fail"><div class="icon">!</div><h3>${t('r_failed')}</h3><p>${esc(errText(f.errorCode, f.error))}</p></div>${info}
      ${serious ? '' : `<p class="center-note">${t('r_failed_sub')}</p>`}
      <div class="buttons center">${f.session || serious ? `<button class="btn" data-action="reveal-backup">${t('open_backup')}</button>` : ''}${serious ? '' : `<button class="btn primary" data-action="restore-retry">${t('retry')}</button>`}</div>${logs}`;
  }
  return runningBody(f, 'restore', steps);
}

const busyText = kind => t(kind === 'backup' ? 'r_busy_backup' : kind === 'restore' ? 'r_busy_restore' : 'r_busy_flash');

function logBlock(f) {
  return f.logs && f.logs.length ? `<details class="log"${S.restore.logOpen ? ' open' : ''}><summary>${t('log')}</summary><pre>${esc(f.logs.join('\n'))}</pre></details>` : '';
}

function deviceInfo(f) {
  return f.mac ? `<dl class="kv"><dt>${t('chip')}</dt><dd>${esc(f.chip)}</dd><dt>${t('mac')}</dt><dd>${esc(f.mac)}</dd><dt>${t('flash_size')}</dt><dd>${esc(f.flash)}</dd></dl>` : '';
}

// Progress view shared by the factory restore and the firmware backup.
function runningBody(f, kind, steps) {
  const label = k => (kind === 'backup' && I18N.zh['b_' + k] ? t('b_' + k) : t('r_' + k));
  let key = f.stage === 'checking' ? 'connecting' : f.stage === 'cardid' ? 'verifying' : f.stage;
  if (!I18N.zh['r_' + key]) key = 'preparing';
  let sub = label(key + '_sub');
  if (f.stage === 'waiting') sub = f.hint === 'multiple' ? t('r_multiple') : f.hint === 'code43' ? t('r_code43', f.port || 'COM') : f.hint === 'not_seen' ? t('r_not_seen') : t('r_replug');
  const waited = f.stage === 'waiting' && f.startedAt ? `<p class="m-sub">${t('r_waited', Math.max(0, Math.round((Date.now() - Date.parse(f.startedAt)) / 1000)), 150)}</p>` : '';
  const idx = Math.max(0, RESTORE_STAGES.indexOf(f.stage));
  const measured = f.stage === 'backup' || (kind === 'restore' && ['downloading', 'writing', 'verifying'].includes(f.stage));
  const bar = f.stage === 'waiting' || (kind === 'backup' && f.stage === 'verifying')
    ? `<div class="big-progress indeterminate"><i></i></div>`
    : `<div class="big-progress"><i data-w="${measured ? f.percent : Math.round((idx / RESTORE_STAGES.length) * 100)}"></i></div>`;
  const writing = kind === 'restore' && ['writing', 'verifying', 'cardid', 'resetting'].includes(f.stage);
  const stop = writing ? '' : `<button class="btn ghost" data-action="restore-cancel" ${f.cancelling ? 'disabled' : ''}>${f.cancelling ? t('restore_stopping') : t('restore_stop')}</button>`;
  return `${steps}<div class="restore-status"><h3><span class="spinner"></span>${label(key)}</h3>${f.hint === 'not_seen' ? `<div class="notice red">${esc(sub)}</div>` : `<p class="m-sub">${esc(sub)}</p>`}${waited}</div>
    ${bar}<div class="progress-meta"><span>${esc(f.port || '')}</span><span>${measured ? f.percent + '%' : ''}</span></div>
    ${deviceInfo(f)}<div class="sp12"></div><div class="notice">${t(kind === 'backup' ? 'b_warn' : 'r_warn')}</div><div class="buttons">${stop}</div>${logBlock(f)}`;
}

function backupMain() {
  const st = S.server;
  const f = st.flash && st.flash.kind === 'backup' ? st.flash : { stage: 'idle', logs: [] };
  if (st.flash.active && st.flash.kind !== 'backup') return `<div class="notice">${busyText(st.flash.kind)}</div>`;
  if (f.stage === 'idle' || f.stage === 'cancelled') {
    const head = f.stage === 'cancelled' ? `<p class="m-sub">${t('r_cancelled')}</p>` : `<p class="m-sub">${t('b_idle_sub')}</p>`;
    return `${head}${st.worker ? '' : `<div class="notice red mt10">${t('err_worker')}</div>`}
      <div class="buttons"><button class="btn soft large wide" data-action="backup-go" ${st.worker ? '' : 'disabled'}>${t('backup_start')}</button></div>${logBlock(f)}`;
  }
  if (f.stage === 'done') {
    return `<div class="result"><div class="icon">✓</div><h3>${t('b_done')}</h3><p>${t('b_done_sub')}</p></div>${f.restarted ? '' : `<div class="notice">${t('r_done_replug')}</div>`}${deviceInfo(f)}
      <dl class="kv"><dt>${t('b_saved_to')}</dt><dd class="ellipsis" title="${esc(f.file || '')}">${esc(f.file || f.session || '')}</dd></dl>
      <div class="buttons"><button class="btn" data-action="reveal-session">${t('open_backup')}</button><button class="btn ghost" data-action="backup-again">${t('backup_again')}</button></div>${logBlock(f)}`;
  }
  if (f.stage === 'failed') {
    return `<div class="result fail"><div class="icon">!</div><h3>${t('b_failed')}</h3><p>${esc(errText(f.errorCode, f.error))}</p></div>${deviceInfo(f)}
      <div class="buttons center"><button class="btn primary" data-action="backup-go">${t('retry')}</button></div>${logBlock(f)}`;
  }
  return runningBody(f, 'backup', '');
}

function updateRestore() {
  for (const [id, body] of [['#backup-main', backupMain], ['#restore-main', restoreMain]]) {
    const el = $(id);
    if (!el) continue;
    const pre = el.querySelector('details.log pre');
    const atBottom = pre ? pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8 : true;
    const top = pre ? pre.scrollTop : 0;
    el.innerHTML = body();
    applyWidths(el);
    const np = el.querySelector('details.log pre');
    if (np) np.scrollTop = atBottom ? np.scrollHeight : top;
  }
  const full = $('#restore-full');
  if (full) full.disabled = S.server.flash.active;
  document.querySelectorAll('[data-action="pick-restore-variant"], [data-action="lookup-restore-sn"], #restore-sn-input')
    .forEach(el => { el.disabled = S.server.flash.active; });
}

async function startRestore() {
  try {
    const full = $('#restore-full');
    if (full) S.restore.full = full.checked;
    const variant = $('#restore-variant');
    if (variant) S.restore.variant = variant.value;
    S.restore.confirm = false;
    await api('restore/start', { fullBackup: S.restore.full, variant: S.restore.variant || '' });
    await poll(true);
  } catch (e) { showError(e); }
}

async function scanPorts() {
  if (S.flash.scanning) return;
  S.flash.scanning = true;
  try {
    const ports = await api('ports');
    S.flash.ports = ports;
    if (!ports.some(p => p.path === S.flash.port && !p.conflict)) {
      const selectable = ports.filter(p => !p.conflict);
      const rec = selectable.find(p => p.recommended);
      S.flash.port = rec ? rec.path : selectable.length === 1 ? selectable[0].path : '';
    }
  } catch (e) {
    S.flash.ports = [];
    if (e.code === 'worker') toast(t('err_worker'), true);
  } finally {
    S.flash.scanning = false;
  }
  if (S.modal === 'flash') updateModal();
}

function startPortScan() {
  stopPortScan();
  S.flash.ports = null;
  scanPorts();
  S.flash.scanTimer = setInterval(() => {
    const f = S.server.flash;
    if (S.modal === 'flash' && (f.stage === 'idle' || f.slug !== S.flash.slug)) scanPorts();
  }, 2500);
}
function stopPortScan() { clearInterval(S.flash.scanTimer); S.flash.scanTimer = null; }

/* ---------------- move dialog ---------------- */
function moveBody() {
  return `<p class="m-title"><b>${t('move_q')}</b></p>
    <div class="folder">${ICON.folder}<code>${esc(S.pendingDir)}</code></div>
    <p class="m-note">${t('move_no_sub')}</p>
    <div class="modal-foot inline"><button class="btn ghost" data-action="close-modal">${t('cancel')}</button><button class="btn" data-action="set-dir" data-mode="switch">${t('move_no')}</button><button class="btn primary" data-action="set-dir" data-mode="move">${t('move_yes')}</button></div>`;
}

/* ---------------- topbar search popover (TapTap-style, matching web HeaderSearch) ---------------- */
const RECENT_SEARCH_KEY = 'ai-passport-recent-searches';
function loadRecentSearches() {
  try {
    const arr = JSON.parse(localStorage.getItem(RECENT_SEARCH_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter(x => typeof x === 'string' && x.trim()).slice(0, 8) : [];
  } catch { return []; }
}
function saveRecentSearch(term) {
  const clean = (term || '').trim();
  if (!clean) return;
  const next = [clean, ...loadRecentSearches().filter(x => x.toLowerCase() !== clean.toLowerCase())].slice(0, 8);
  try { localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(next)); } catch { /* ignore */ }
}
function removeRecentSearch(term) {
  const next = loadRecentSearches().filter(x => x !== term);
  try { localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(next)); } catch { /* ignore */ }
}
function clearRecentSearches() {
  try { localStorage.removeItem(RECENT_SEARCH_KEY); } catch { /* ignore */ }
}

function conciseSearchKeyword(title) {
  const cleaned = (title || '').split(/\s*[·—–|｜：:]\s*|\s+-\s+|(?<=[\u4e00-\u9fa5])-(?=[\u4e00-\u9fa5])/)[0].trim() || (title || '').trim();
  if (lang === 'zh') {
    const shortZh = cleaned.replace(/\s+\d+\s*款.*$/, '').trim();
    if (shortZh.length <= 12) return shortZh;
    const lead = (shortZh.split(/\s+/)[0] || '').trim();
    if (/^[A-Za-z0-9._-]{3,}$/.test(lead)) return lead;
    return shortZh.slice(0, 12).trim();
  }
  return cleaned.length > 24 ? cleaned.slice(0, 24).trim() : cleaned;
}

function hotSearchPlays() {
  if (S.catalog && Array.isArray(S.catalog.ranking) && S.catalog.ranking.length) {
    return S.catalog.ranking.filter(p => p && !p.removed);
  }
  const plays = ((S.catalog && S.catalog.plays) || []).filter(p => !p.removed);
  return plays.slice().sort((a, b) => (b.downloads * 2 + b.hearts * 3) - (a.downloads * 2 + a.hearts * 3) || b.id - a.id);
}

function hotSearchChips() {
  const chips = [];
  const seen = new Set();
  for (const p of hotSearchPlays().slice(0, 24)) {
    const kw = conciseSearchKeyword(pick(p.title));
    const key = kw.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const rank = chips.length + 1;
    chips.push({ kind: 'query', label: kw, value: kw, rank: rank <= 3 ? rank : 0 });
    if (chips.length >= 6) break;
  }
  for (const tab of tabTopics()) {
    const label = pick(tab.name).trim();
    const key = label.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    chips.push({ kind: 'tab', label, value: tab.key, rank: 0 });
    if (chips.length >= 9) break;
  }
  return chips;
}

function highlightMatch(title, query) {
  const q = (query || '').trim();
  if (!q) return esc(title);
  const idx = title.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return esc(title);
  return esc(title.slice(0, idx)) + `<mark>${esc(title.slice(idx, idx + q.length))}</mark>` + esc(title.slice(idx + q.length));
}

let searchLiveTimer = null;
function scheduleOnlineSearch(query) {
  clearTimeout(searchLiveTimer);
  const q = (query || '').trim();
  if (!isOnlineCatalog() || !q) {
    S.search.matches = null;
    S.search.matchesQ = '';
    S.search.loading = false;
    return;
  }
  const seq = ++S.search.seq;
  S.search.loading = true;
  searchLiveTimer = setTimeout(async () => {
    try {
      const page = await api('plays?limit=8&offset=0&q=' + encodeURIComponent(q), undefined, 15000);
      if (S.search.seq !== seq) return;
      const list = Array.isArray(page && page.plays) ? page.plays : [];
      indexPlays(list);
      S.search.matches = list;
      S.search.matchesQ = q;
      S.search.loading = false;
    } catch {
      if (S.search.seq !== seq) return;
      S.search.loading = false;
    }
    if (S.modal === 'search') updateSearchBody();
  }, 220);
}

function searchLiveMatches(query) {
  const q = (query || '').trim();
  if (!q) return [];
  if (isOnlineCatalog() && S.search.matchesQ === q && Array.isArray(S.search.matches)) {
    return S.search.matches.slice(0, 8);
  }
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length || !S.catalog) return [];
  const pool = isOnlineCatalog() ? Array.from(S.bySlug.values()) : S.catalog.plays;
  const list = pool.filter(p => {
    if (p.removed) return false;
    const hay = [p.title.zh, p.title.en, p.description.zh, p.description.en, p.author.name, p.slug].join(' ').toLowerCase();
    return terms.every(x => hay.includes(x));
  });
  const qLow = terms.join(' ');
  list.sort((a, b) => {
    const aT = pick(a.title).toLowerCase().includes(qLow) ? 1 : 0;
    const bT = pick(b.title).toLowerCase().includes(qLow) ? 1 : 0;
    if (aT !== bT) return bT - aT;
    return (b.downloads - a.downloads) || (b.hearts - a.hearts);
  });
  return list.slice(0, 8);
}

function renderSearchPlayItem(p, rank, query) {
  const title = pick(p.title);
  const rankBadge = rank > 0 ? `<span class="hs-play-rank${rank <= 3 ? ` hs-play-rank-${rank}` : ''}">${rank}</span>` : '';
  return `<button type="button" class="hs-play-card" data-action="search-open-play" data-slug="${esc(p.slug)}">
    <span class="hs-play-thumb">${p.thumb || p.cover ? `<img src="${media(p.thumb || p.cover)}" alt="" loading="lazy">` : ''}${rankBadge}</span>
    <span class="hs-play-info">
      <span class="hs-play-name">${query ? highlightMatch(title, query) : esc(title)}</span>
      <span class="hs-play-meta"><span class="hs-play-cat">${esc(categoryName(p.category))}</span><span>↓ ${fmtNum(p.downloads)}</span><span>♥ ${fmtNum(p.hearts)}</span></span>
    </span>
    <span class="hs-play-cta">${t('hs_play')}</span>
  </button>`;
}

function renderSearchBody() {
  const q = (S.search.q || '').trim();
  const chips = hotSearchChips();
  if (q) {
    const matches = searchLiveMatches(q);
    return `<div class="hs-section">
      <div class="hs-head"><h3 class="hs-title"><span class="hs-icon">${searchIconSvg(14)}</span>${t('hs_matching')}</h3></div>
      <div class="hs-results">
        ${matches.map(p => renderSearchPlayItem(p, 0, q)).join('')}
        ${!matches.length ? `<div class="hs-empty">${esc(t('hs_empty', q))}</div>` : ''}
        <button type="button" class="hs-submit-row" data-action="search-submit">
          <span class="hs-submit-main">${searchIconSvg(14)}<span>${t('hs_view_all')}</span><span class="hs-submit-q">「${esc(q)}」</span></span>
          <kbd class="hs-kbd">↵</kbd>
        </button>
      </div>
      ${!matches.length && chips.length ? `<div class="hs-section"><div class="hs-head"><h3 class="hs-title">${t('hs_hot')}</h3></div><div class="hs-chips">${chips.slice(0, 6).map(c => `<button type="button" class="hs-chip" data-action="${c.kind === 'tab' ? 'search-pick-tab' : 'search-pick-query'}" data-value="${esc(c.value)}"><span class="hs-chip-text">${esc(c.label)}</span></button>`).join('')}</div></div>` : ''}
    </div>`;
  }
  const recent = loadRecentSearches();
  const recentHtml = recent.length ? `<div class="hs-section">
    <div class="hs-head"><h3 class="hs-title"><span class="hs-icon">${ICON.history}</span>${t('hs_recent')}</h3><button type="button" class="hs-clear-btn" data-action="search-clear-recent">${t('hs_clear')}</button></div>
    <div class="hs-chips">${recent.map(term => `<span class="hs-chip-wrap"><button type="button" class="hs-chip" data-action="search-pick-query" data-value="${esc(term)}"><span class="hs-chip-text">${esc(term)}</span></button><button type="button" class="hs-chip-rm" data-action="search-rm-recent" data-value="${esc(term)}" aria-label="${esc(t('hs_clear'))}">×</button></span>`).join('')}</div>
  </div>` : '';
  const flameSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.9 2.3c.3 2.7-1.1 4.8-2.6 6.4-1.3 1.4-2.3 2.7-2.3 4.6 0 2.3 1.8 4.2 4.1 4.2 2.4 0 4.3-1.9 4.3-4.4 0-1.5-.6-2.8-1.5-3.9 2.6.9 4.6 3.5 4.6 6.6 0 3.9-3.2 7.1-7.2 7.1-4.1 0-7.4-3.2-7.4-7.3 0-3.2 1.7-5.8 3.6-8 1.5-1.7 3.1-3.4 4.4-5.3Z"/></svg>';
  const hotHtml = chips.length ? `<div class="hs-section">
    <div class="hs-head"><h3 class="hs-title"><span class="hs-icon hs-icon-hot">${flameSvg}</span>${t('hs_hot')}</h3><span class="hs-more">${t('hs_hot_sub')}</span></div>
    <div class="hs-chips">${chips.map(c => {
      const rankCls = c.rank ? ` hs-chip-hot-${c.rank}` : '';
      return `<button type="button" class="hs-chip${rankCls}" data-action="${c.kind === 'tab' ? 'search-pick-tab' : 'search-pick-query'}" data-value="${esc(c.value)}">${c.rank ? `<span class="hs-chip-rank">${c.rank}</span>` : ''}<span class="hs-chip-text">${esc(c.label)}</span>${c.kind === 'tab' ? `<span class="hs-chip-tag">${t('hs_topic')}</span>` : ''}</button>`;
    }).join('')}</div>
  </div>` : '';
  const list = S.search.tab === 'picks' ? featuredPlays().slice(0, 6) : hotSearchPlays().slice(0, 6);
  const recHtml = list.length ? `<div class="hs-section">
    <div class="hs-head">
      <h3 class="hs-title"><span class="hs-icon">${ICON.star}</span>${t('hs_rec')}</h3>
      <div class="hs-head-actions">
        <div class="hs-tabs">
          <button type="button" class="hs-tab${S.search.tab === 'hot' ? ' active' : ''}" data-action="search-tab" data-tab="hot">${t('hs_tab_hot')}</button>
          <button type="button" class="hs-tab${S.search.tab === 'picks' ? ' active' : ''}" data-action="search-tab" data-tab="picks">${t('hs_tab_picks')}</button>
        </div>
        <button type="button" class="hs-more" data-action="search-all-hot">${t('hs_all')}</button>
      </div>
    </div>
    <div class="hs-grid">${list.map((p, i) => renderSearchPlayItem(p, i + 1, '')).join('')}</div>
  </div>` : '';
  return recentHtml + hotHtml + recHtml;
}

function renderSearchModal() {
  const q = S.search.q || '';
  return `<div class="overlay search-overlay" data-action="search-overlay"><div class="hs-panel" role="dialog" aria-modal="true" aria-label="${esc(t('nav_search'))}">
    <div class="hs-bar">
      <span class="hs-bar-icon">${searchIconSvg(16)}</span>
      <input id="top-search-input" type="search" value="${esc(q)}" placeholder="${esc(t('search_ph'))}" autocomplete="off" spellcheck="false">
      ${q ? `<button type="button" class="hs-bar-clear" data-action="search-clear-input" aria-label="${esc(t('hs_clear'))}">×</button>` : ''}
      <kbd class="hs-kbd">ESC</kbd>
    </div>
    <div id="hs-body" class="hs-body">${renderSearchBody()}</div>
  </div></div>`;
}

function updateSearchBody() {
  const body = $('#hs-body');
  if (body) body.innerHTML = renderSearchBody();
  const clearBtn = $('.hs-bar-clear');
  const q = S.search.q || '';
  if (q && !clearBtn) {
    const inp = $('#top-search-input');
    if (inp) inp.insertAdjacentHTML('afterend', `<button type="button" class="hs-bar-clear" data-action="search-clear-input" aria-label="${esc(t('hs_clear'))}">×</button>`);
  } else if (!q && clearBtn) {
    clearBtn.remove();
  }
}

function commitSearch(query) {
  const clean = (query || '').trim();
  if (clean) saveRecentSearch(clean);
  S.view.q = clean;
  S.modal = null;
  location.hash = libraryHash();
  render();
}

/* ---------------- modal management ---------------- */
function renderModal() {
  const root = $('#modal-root');
  if (S.modal === 'search') {
    if ($('#top-search-input')) {
      renderTop();
      updateSearchBody();
      return;
    }
    root.innerHTML = renderSearchModal();
    renderTop();
    const inp = $('#top-search-input');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    return;
  }
  if (S.detail.slug && !S.modal) {
    root.innerHTML = renderDetail();
    applyWidths(root);
    return;
  }
  if (!S.modal) { root.innerHTML = ''; return; }
  const flashTitle = S.flash.mode === 'file' ? t('local_title') : S.flash.mode === 'backup' ? t('backup_write_title') : t('flash_title');
  const titles = { sync: S.server.sync.kind === 'move' ? t('move_title') : t('sync_title'), flash: flashTitle, move: t('move_title'), account: t('login_title'), wireless: t('wi_title'), crop: t('pp_crop'), 'app-update': t('app_update_modal_title') };
  root.innerHTML = `<div class="overlay"><div class="modal narrow" role="dialog" aria-modal="true">
    <div class="modal-head"><h2>${titles[S.modal]}</h2>${canClose() ? `<button class="close" data-action="close-modal" aria-label="close">${ICON.close}</button>` : ''}</div>
    <div class="modal-body sync-card" id="modal-body"></div></div></div>`;
  updateModal();
}

function canClose() {
  if (S.modal === 'flash') return !S.server.flash.active;
  if (S.modal === 'wireless') return !instInstalling();
  return true;
}

function updateModal() {
  const body = $('#modal-body');
  if (!body) return;
  const open = body.querySelector('details.log');
  const wasOpen = open && open.open;
  const pre = body.querySelector('details.log pre');
  const atBottom = pre ? pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8 : true;
  if (S.modal === 'account') { body.innerHTML = accountBody(); return; }
  if (S.modal === 'app-update') { body.innerHTML = appUpdateModalBody(); return; }
  if (S.modal === 'wireless' || S.modal === 'crop') {
    bleReplace(body, S.modal === 'wireless' ? wirelessBody() : cropBody());
    if (S.modal === 'crop') cropDraw();
    return;
  }
  body.innerHTML = S.modal === 'sync' ? syncBody() : S.modal === 'flash' ? flashBody() : moveBody();
  applyWidths(body);
  const nd = body.querySelector('details.log');
  if (nd && wasOpen) {
    nd.open = true;
    const np = nd.querySelector('pre');
    if (atBottom) np.scrollTop = np.scrollHeight;
  }
  const head = $('#modal-root .modal-head');
  if (head) {
    const hasClose = !!head.querySelector('.close');
    if (hasClose !== canClose()) renderModal();
  }
}

function closeModal() {
  if (S.modal === 'wireless' && instInstalling()) return;
  if (S.modal === 'crop' && BL.crop) { if (BL.crop.bmp.close) BL.crop.bmp.close(); BL.crop = null; }
  if (S.modal === 'flash') {
    if (S.server.flash.active) return;
    stopPortScan();
    api('flash/reset', {}).catch(() => {});
  }
  S.modal = null;
  renderModal();
  renderTop();
  bleSyncScan();
}

/* ---------------- settings ---------------- */
function renderSettings() {
  const st = S.server;
  const lib = st.library;
  const reveal = st.platform === 'windows' ? t('reveal_win') : t('reveal');
  const up = st.update;
  let updateLine = '';
  if (S.checking || up.checking) updateLine = t('checking');
  else if (up.checkedAt && up.checkedAt[0] !== '0') updateLine = up.error ? errText('network') : up.available ? t('banner_update', up.changes) : t('up_to_date');
  return `<div class="settings">
    <a class="btn ghost small" href="#/me">‹ ${t('nav_me')}</a>
    <h1>${t('settings_title')}</h1>
    <section class="panel">
      <h2>${t('s_library')}</h2><p>${t('s_library_sub')}</p>
      ${st.native
        ? `<div class="folder">${ICON.folder}<code title="${esc(lib.dir)}">${esc(lib.dir || '—')}</code></div>`
        : `<div class="folder">${ICON.folder}<input id="dir-input" value="${esc(lib.dir)}" placeholder="${esc(t('path_ph'))}" spellcheck="false"></div>`}
      <dl class="kv" id="usage"><dt>${t('usage')}</dt><dd>…</dd></dl>
      <div class="buttons">
        <button class="btn" data-action="choose-dir" ${st.sync.running || st.flash.active ? 'disabled' : ''}>${t('change_dir')}</button>
        ${st.native ? `<button class="btn ghost" data-action="reveal-library" ${lib.dir ? '' : 'disabled'}>${reveal}</button>` : ''}
      </div>
    </section>
    <section class="panel">
      <h2>${t('s_data')}</h2><p>${t('s_data_sub')}</p>
      <dl class="kv">
        <dt>${t('mode_label')}</dt><dd>${lib.hasIndex ? t('mode_offline') : t('mode_online')}</dd>
        <dt>${t('last_sync')}</dt><dd>${lib.hasIndex ? fmtTime(lib.syncedAt) : t('never')}</dd>
        <dt>${t('plays_ready')}</dt><dd>${lib.hasIndex ? `${lib.ready} / ${lib.plays}` : '—'}</dd>
        <dt>${t('status')}</dt><dd>${lib.hasIndex ? (lib.complete ? t('complete') : t('incomplete')) : t('mode_online')}</dd>
      </dl>
      <div class="buttons">
        <button class="btn primary" data-action="refresh-catalog" ${S.catalogLoading ? 'disabled' : ''}>${t('refresh_online')}</button>
        <button class="btn ghost" data-action="start-sync" ${st.sync.running ? 'disabled' : ''}>${lib.hasIndex ? t('update_now') : t('offline_download')}</button>
        <span class="inline-note">${esc(updateLine)}</span>
      </div>
    </section>
    <section class="panel">
      <h2>${t('s_language')}</h2>
      <div class="segmented mt10">${[['auto', t('lang_auto')], ['zh', '中文'], ['en', 'English']].map(([k, label]) => `<button class="${st.language === k ? 'active' : ''}" data-action="set-lang" data-lang="${k}">${label}</button>`).join('')}</div>
    </section>
    <section class="panel">
      <h2>${t('s_region')}</h2><p>${t('s_region_sub')}</p>
      <div class="segmented">${[['https://ai-passport.folotoy.cn', t('region_cn')], ['https://ai-passport.folotoy.com', t('region_global')]].map(([origin, label]) => `<button class="${(st.origin || 'https://ai-passport.folotoy.cn') === origin ? 'active' : ''}" data-action="set-origin" data-origin="${origin}" ${st.sync.running || st.flash.active ? 'disabled' : ''}>${label}</button>`).join('')}</div>
    </section>
    ${S.advanced ? batchPanel() : ''}
    <section class="panel">
      <h2>${t('s_about')}</h2>
      <dl class="kv">
        <dt>${t('version')}</dt><dd class="version-tap" data-action="version-tap">${esc(st.version)}</dd>
        <dt>${t('worker')}</dt><dd>${st.worker ? t('worker_ok') : t('worker_missing')}</dd>
        <dt>${t('source')}</dt><dd>${esc((st.origin || 'https://ai-passport.folotoy.cn').replace(/^https?:\/\//, ''))}</dd>
        <dt>${t('operator')}</dt><dd>${esc(operatorName(st.origin))}</dd>
      </dl>
      ${appUpdateBlock()}
    </section>
  </div>`;
}

function operatorName(origin) {
  const isGlobal = String(origin || '').includes('folotoy.com');
  if (isGlobal) {
    return lang === 'en' ? 'SiliconPear Technology (Hong Kong) Limited' : '喜梨科技香港有限公司';
  }
  return lang === 'en' ? 'Shanghai SiliconPear Technology Co., Ltd.' : '上海喜梨信息科技有限公司';
}

const APP_UPDATE_SKIP_KEY = 'ai-passport-skip-update';
function skippedUpdateVersion() {
  try { return localStorage.getItem(APP_UPDATE_SKIP_KEY) || ''; } catch { return ''; }
}
function setSkippedUpdateVersion(ver) {
  try {
    if (ver) localStorage.setItem(APP_UPDATE_SKIP_KEY, ver);
    else localStorage.removeItem(APP_UPDATE_SKIP_KEY);
  } catch { /* ignore */ }
}

function appUpdateInstallHint() {
  const plat = (S.server && S.server.platform) || '';
  if (plat === 'darwin') return t('app_update_hint_mac');
  if (plat === 'windows') return t('app_update_hint_win');
  return t('app_update_hint_linux');
}

function appUpdateModalBody() {
  const up = S.appUpdate && S.appUpdate.data;
  if (!up || !up.available) {
    return `<p class="m-sub">${esc(t('app_update_latest'))}</p><div class="modal-foot inline"><button class="btn primary" data-action="close-modal">${t('done')}</button></div>`;
  }
  const cur = up.currentVersion || (S.server && S.server.version) || '';
  const summary = appUpdateSummary(up);
  const metaParts = [up.date, up.fileName, up.fileSize ? fmtBytes(up.fileSize) : ''].filter(Boolean);
  return `<div class="up-ver-row">
      <div class="up-ver-box"><span>${esc(t('app_update_current'))}</span><b>v${esc(cur)}</b></div>
      <span class="up-ver-arrow">→</span>
      <div class="up-ver-box up-ver-new"><span>${esc(t('app_update_latest_lbl'))}</span><b>v${esc(up.latestVersion)}</b></div>
    </div>
    ${metaParts.length ? `<div class="up-meta">${esc(metaParts.join(' · '))}</div>` : ''}
    ${summary ? `<div class="up-summary">${esc(summary)}</div>` : ''}
    <p class="m-note">${esc(appUpdateInstallHint())}</p>
    <div class="up-foot">
      <button class="btn ghost small" data-action="skip-app-update">${t('app_update_skip')}</button>
      <div class="up-foot-right">
        ${up.notesUrl ? `<button class="btn ghost small" data-action="open-app-notes">${t('app_update_notes')} ↗</button>` : ''}
        <button class="btn small" data-action="close-modal">${t('app_update_later')}</button>
        ${up.downloadUrl ? `<button class="btn primary small" data-action="open-app-update">${t('app_update_download')}</button>` : ''}
      </div>
    </div>`;
}

async function checkAppUpdate(silent = false) {
  if (S.appUpdate.checking) return;
  S.appUpdate.checking = true;
  if (!silent) { S.appUpdate.error = ''; render(); }
  try {
    const data = await api('app-update');
    const prevPrompted = S.appUpdate.promptedVersion || '';
    S.appUpdate = { checking: false, checked: true, data, error: '', promptedVersion: prevPrompted };
    if (!silent && !data.available) {
      toast(`${t('app_update_latest')} (v${data.currentVersion || (S.server && S.server.version) || ''})`);
    } else if (data.available) {
      const busy = !!(S.modal || S.detail.slug || (S.server && S.server.flash && S.server.flash.active));
      const skipped = silent && (skippedUpdateVersion() === data.latestVersion || prevPrompted === data.latestVersion);
      if (!silent || (!skipped && !busy)) {
        S.appUpdate.promptedVersion = data.latestVersion;
        S.modal = 'app-update';
        renderModal();
      }
    }
  } catch (e) {
    S.appUpdate = { checking: false, checked: true, data: S.appUpdate.data, error: silent ? '' : t('app_update_err'), promptedVersion: S.appUpdate.promptedVersion || '' };
    if (!silent) toast(t('app_update_err'), true);
  }
  renderTop();
  const r = parseRoute();
  if (r.name === 'settings' || r.name === 'me') render();
}

function appUpdateSummary(up) {
  if (!up) return '';
  return lang === 'en' ? (up.summaryEn || up.summaryZh || '') : (up.summaryZh || up.summaryEn || '');
}

function appUpdateBanner() {
  const up = S.appUpdate.data;
  if (!up || !up.available) return '';
  const summary = appUpdateSummary(up);
  return `<section class="panel update-banner"><div class="row"><div><b>${esc(t('app_update_found', up.latestVersion))}</b>${summary ? `<p class="m-sub">${esc(summary)}</p>` : ''}</div>
    <div class="buttons">${up.downloadUrl ? `<button class="btn primary small" data-action="open-app-update">${t('app_update_download')}</button>` : ''}${up.notesUrl ? `<button class="btn ghost small" data-action="open-app-notes">${t('app_update_notes')} ↗</button>` : ''}</div></div></section>`;
}

function appUpdateBlock() {
  const au = S.appUpdate;
  const up = au.data;
  let note = '';
  if (au.checking) note = t('app_update_checking');
  else if (au.error) note = au.error;
  else if (up && up.available) note = `${t('app_update_found', up.latestVersion)}${appUpdateSummary(up) ? ' · ' + appUpdateSummary(up) : ''}`;
  else if (au.checked) note = t('app_update_latest');
  return `<div class="buttons">
    <button class="btn" data-action="check-app-update" ${au.checking ? 'disabled' : ''}>${t('app_update_check')}</button>
    ${up && up.available && up.downloadUrl ? `<button class="btn primary" data-action="open-app-update">${t('app_update_download')}</button>` : ''}
    ${up && up.available && up.notesUrl ? `<button class="btn ghost" data-action="open-app-notes">${t('app_update_notes')} ↗</button>` : ''}
    ${note ? `<span class="inline-note">${esc(note)}</span>` : ''}
  </div>`;
}

async function refreshUsage() {
  const el = $('#usage');
  if (!el || !S.server.library.dir) { if (el) el.innerHTML = `<dt>${t('usage')}</dt><dd>—</dd>`; return; }
  try {
    const u = await api('library/usage');
    const cur = $('#usage');
    if (cur) cur.innerHTML = `<dt>${t('usage')}</dt><dd>${fmtBytes(u.bytes)}</dd><dt>${t('files')}</dt><dd>${u.files}</dd><dt>${t('free')}</dt><dd>${fmtBytes(u.free)}</dd>`;
  } catch { /* ignore */ }
}

/* ---------------- actions ---------------- */
async function chooseDir() {
  if (S.server.native) {
    const r = await api('library/choose', {});
    return r && r.dir ? r.dir : '';
  }
  const input = $('#dir-input');
  return input ? input.value.trim() : '';
}

async function startSync() {
  try {
    await api('sync/start', {});
    S.modal = S.server.library.hasIndex ? 'sync' : null;
    await poll();
    renderModal();
  } catch (e) { showError(e); }
}

const actions = {
  'cat': el => { S.view.cat = el.dataset.cat; S.view.tab = 'all'; location.hash = libraryHash(); },
  'tab': el => { S.view.tab = el.dataset.tab; location.hash = libraryHash(); },
  'device-filter': el => { S.view.device = el.dataset.device; location.hash = libraryHash(); },
  'sort': el => { S.view.sort = el.dataset.sort; location.hash = libraryHash(); },
  'open-play': el => { location.hash = '#/play/' + encodeURIComponent(el.dataset.slug); },
  'close-detail': () => closeDetail(),
  'overlay': (el, ev) => { if (ev.target === el) closeDetail(); },
  'img': el => { S.detail.img = Number(el.dataset.i); renderModal(); },
  'detail-tab': el => { S.detail.tab = el.dataset.tab; renderModal(); },
  'rail': el => { const r = $('#rail'); if (r) r.scrollBy({ left: Number(el.dataset.dir) * r.clientWidth, behavior: 'smooth' }); },
  'toggle-lang': async () => { await setLanguage(lang === 'zh' ? 'en' : 'zh'); },
  'set-lang': async el => { await setLanguage(el.dataset.lang); },
  'set-origin': async el => {
    try {
      await api('settings', { origin: el.dataset.origin });
      toast(t('region_switched'));
      await poll(true);
      if (typeof refreshMe === 'function') refreshMe();
      if (typeof window.MotionZoneUI === 'object' && window.MotionZoneUI && typeof window.MotionZoneUI.refreshCatalog === 'function') {
        window.MotionZoneUI.refreshCatalog();
      }
    } catch (e) { showError(e); }
  },
  'check-app-update': () => checkAppUpdate(false),
  'open-app-update-modal': () => {
    if (S.modal && !canClose()) return;
    S.modal = 'app-update';
    renderModal();
  },
  'skip-app-update': () => {
    const ver = S.appUpdate && S.appUpdate.data && S.appUpdate.data.latestVersion;
    if (ver) {
      setSkippedUpdateVersion(ver);
      toast(t('app_update_skipped', ver));
    }
    closeModal();
  },
  'open-app-update': () => {
    const u = S.appUpdate.data && S.appUpdate.data.downloadUrl;
    if (u) api('open-update', { url: u }).catch(showError);
  },
  'open-app-notes': () => {
    const u = S.appUpdate.data && S.appUpdate.data.notesUrl;
    if (u) api('open-update', { url: u }).catch(showError);
  },
  // Hidden settings: tap the version number 5 times within 3 seconds to show or hide them.
  'version-tap': () => {
    const now = Date.now();
    S.versionTaps = S.versionTaps.filter(x => now - x < 3000).concat(now);
    if (S.versionTaps.length < 5) return;
    S.versionTaps = [];
    S.advanced = !S.advanced;
    localStorage.setItem('plays-advanced', S.advanced ? '1' : '0');
    toast(t(S.advanced ? 'hidden_on' : 'hidden_off'));
    render();
  },
  'open-sync': () => { S.modal = 'sync'; renderModal(); },
  'start-sync': () => startSync(),
  'cancel-sync': async () => { await api('sync/cancel', {}).catch(showError); poll(); },
  'close-modal': () => closeModal(),
  'welcome-start': async () => {
    try {
      const lib = S.server.library;
      const dir = S.server.native ? (S.pendingDir || lib.dir || lib.defaultDir) : ($('#dir-input') || {}).value;
      if (dir && dir !== lib.dir) await api('library/set', { dir, mode: 'switch' });
      await poll();
      if (S.server.library.hasIndex) { await loadCatalog(); render(); return; }
      await startSync();
      render();
    } catch (e) { showError(e); }
  },
  'choose-dir-welcome': async () => {
    try { const d = await chooseDir(); if (d) { S.pendingDir = d; render(); } } catch (e) { showError(e); }
  },
  'choose-dir': async () => {
    try {
      const d = await chooseDir();
      if (!d || d === S.server.library.dir) return;
      S.pendingDir = d;
      if (S.server.library.hasIndex) { S.modal = 'move'; renderModal(); return; }
      await api('library/set', { dir: d, mode: 'switch' });
      toast(t('dir_changed'));
      await poll(true);
    } catch (e) { showError(e); }
  },
  'set-dir': async el => {
    try {
      const mode = el.dataset.mode;
      await api('library/set', { dir: S.pendingDir, mode });
      S.modal = mode === 'move' ? 'sync' : null;
      if (mode !== 'move') toast(t('dir_changed'));
      await poll(true);
      renderModal();
    } catch (e) { S.modal = null; renderModal(); showError(e); }
  },
  'reveal-library': () => api('reveal', { target: 'library' }).catch(showError),
  'reveal-play': el => api('reveal', { target: 'play', slug: el.dataset.slug }).catch(showError),
  'open-web': el => api('open-web', { slug: el.dataset.slug }).catch(showError),
  'check-update': async () => {
    S.checking = true; render();
    try { await api('update/check', {}); await new Promise(r => setTimeout(r, 1200)); } catch (e) { showError(e); }
    S.checking = false; await poll(); render();
  },
  'flash': el => {
    if (S.server.flash.active && S.server.flash.kind !== 'flash') { toast(t('err_busy'), true); return; }
    S.flash.slug = el.dataset.slug;
    S.flash.mode = 'play';
    S.flash.port = '';
    S.flash.agree = false;
    S.modal = 'flash';
    api('flash/reset', {}).catch(() => {});
    S.server.flash = { stage: 'idle', logs: [] };
    const p = S.bySlug.get(S.flash.slug);
    renderModal();
    if (p && !p.ready) requestFetch(p.slug);
    else startPortScan();
  },
  'open-search': () => {
    if (S.modal && !canClose()) return;
    S.search.q = S.view.q || '';
    S.modal = 'search';
    if (S.search.q) scheduleOnlineSearch(S.search.q);
    renderModal();
  },
  'search-overlay': (el, ev) => { if (ev.target === el) closeModal(); },
  'search-clear-input': () => {
    S.search.q = '';
    S.search.matches = null;
    S.search.matchesQ = '';
    S.search.loading = false;
    const inp = $('#top-search-input');
    if (inp) { inp.value = ''; inp.focus(); }
    updateSearchBody();
  },
  'search-submit': () => commitSearch(S.search.q),
  'search-pick-query': el => commitSearch(el.dataset.value || ''),
  'search-pick-tab': el => {
    S.view.cat = 'all';
    S.view.tab = el.dataset.value || 'all';
    S.view.q = '';
    S.modal = null;
    location.hash = libraryHash();
    render();
  },
  'search-open-play': el => {
    const p = S.bySlug.get(el.dataset.slug);
    if (p) saveRecentSearch(pick(p.title));
    S.modal = null;
    location.hash = '#/play/' + encodeURIComponent(el.dataset.slug);
    renderTop();
  },
  'search-tab': el => { S.search.tab = el.dataset.tab === 'picks' ? 'picks' : 'hot'; updateSearchBody(); },
  'search-all-hot': () => {
    S.view.cat = 'all'; S.view.tab = 'all'; S.view.q = '';
    S.view.sort = S.search.tab === 'picks' ? 'newest' : 'downloads';
    S.modal = null;
    location.hash = libraryHash();
    render();
  },
  'search-clear-recent': () => { clearRecentSearches(); updateSearchBody(); },
  'search-rm-recent': el => { removeRecentSearch(el.dataset.value || ''); updateSearchBody(); },
  'clear-search-filter': () => {
    S.view.q = '';
    history.replaceState(null, '', libraryHash());
    render();
  },
  'refresh-catalog': async () => {
    if (S.catalogLoading) return;
    S.catalogLoading = true;
    render();
    await loadCatalog(true);
    if (isOnlineCatalog() && !isDefaultView(S.view)) loadOnlinePage(false);
    render();
  },
  'retry-page': () => loadOnlinePage(S.list.plays.length > 0),
  'fetch-retry': () => { requestFetch(S.flash.slug); updateModal(); },
  'pick-port': el => { S.flash.port = el.value; updateModal(); },
  'scan-ports': () => { S.flash.ports = null; updateModal(); scanPorts(); },
  'start-flash': async () => {
    try {
      await startFlashTarget();
      await poll();
      renderModal();
    } catch (e) { showError(e); }
  },
  'go-restore': (el, ev) => { ev.preventDefault(); if (S.server.flash.active) return; closeModal(); location.hash = '#/tools/restore'; },
  'restore-confirm': () => { S.restore.confirm = true; updateRestore(); },
  'restore-unconfirm': () => { S.restore.confirm = false; updateRestore(); },
  'restore-go': () => startRestore(),
  'pick-restore-variant': el => {
    S.restore.variant = el.dataset.variant || '';
    S.restore.userPicked = true;
    render();
  },
  'lookup-restore-sn': () => {
    const inp = $('#restore-sn-input');
    lookupRestoreSn(inp ? inp.value : '', false);
  },
  'restore-retry': async () => { await api('flash/reset', {}).catch(() => {}); await startRestore(); },
  'restore-reset': async () => { await api('flash/reset', {}).catch(() => {}); await poll(true); },
  'backup-go': async () => {
    try { await api('flash/reset', {}).catch(() => {}); await api('firmware-backup/start', {}); await poll(true); } catch (e) { showError(e); }
  },
  'backup-again': async () => { await api('flash/reset', {}).catch(() => {}); await poll(true); },
  'restore-cancel': async () => { try { await api('restore/cancel', {}); } catch (e) { showError(e); } poll(); },
  'reveal-backup': () => api('reveal', { target: 'backup' }).catch(showError),
  'reveal-session': () => api('reveal', { target: 'restore-session' }).catch(showError),
  'choose-backup': async () => {
    try {
      if (S.server.native) await api('backup/choose', {});
      else await api('backup/set', { dir: (($('#backup-input') || {}).value || '').trim() });
      toast(t('saved'));
      await poll(true);
    } catch (e) { showError(e); }
  },
  'flash-retry': async () => {
    await api('flash/reset', {}).catch(() => {});
    S.server.flash = { stage: 'idle', logs: [] };
    renderModal();
    scanPorts();
  },
};

function closeDetail() {
  location.hash = libraryHash();
}

async function setLanguage(l) {
  try {
    await api('settings', { language: l });
    S.server.language = l;
    render();
  } catch (e) { showError(e); }
}

document.addEventListener('click', ev => {
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const fn = actions[el.dataset.action];
  if (!fn) return;
  if (el.dataset.action === 'pick-port' || el.dataset.action === 'flash-agree') return; // handled on change
  if (el.closest('.card, .feature-card') && el.dataset.action !== 'open-play') ev.stopPropagation();
  fn(el, ev);
});
document.addEventListener('change', ev => {
  if (ev.target.matches('[data-action="pick-port"]')) actions['pick-port'](ev.target);
  if (ev.target.matches('[data-action="flash-agree"]')) { S.flash.agree = ev.target.checked; updateModal(); }
  if (ev.target.id === 'restore-full') S.restore.full = ev.target.checked;
  if (ev.target.id === 'restore-variant') S.restore.variant = ev.target.value;
});
document.addEventListener('toggle', ev => {
  if (ev.target.matches && ev.target.matches('#restore-main details.log, #backup-main details.log')) S.restore.logOpen = ev.target.open;
}, true);
let searchTimer = null;
document.addEventListener('input', ev => {
  if (ev.target.id === 'top-search-input') {
    S.search.q = ev.target.value;
    scheduleOnlineSearch(S.search.q);
    updateSearchBody();
    return;
  }
  if (ev.target.id !== 'search') return;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    S.view.q = ev.target.value;
    history.replaceState(null, '', libraryHash());
    refreshGrid();
  }, 160);
});
document.addEventListener('keydown', ev => {
  if (typeof window.MotionZoneUI === 'object' && window.MotionZoneUI && (window.MotionZoneUI.isBigScreen() || window.MotionZoneUI.isPickerOpen())) {
    return;
  }
  if (ev.key === 'Enter' && ev.target && ev.target.id === 'top-search-input') {
    ev.preventDefault();
    commitSearch(S.search.q);
    return;
  }
  if (ev.key === 'Escape') {
    if (S.modal && canClose()) closeModal();
    else if (S.detail.slug) closeDetail();
    return;
  }
  const tag = ev.target && ev.target.tagName;
  const editing = tag === 'INPUT' || tag === 'TEXTAREA' || (ev.target && ev.target.isContentEditable);
  if (((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') || (ev.key === '/' && !editing && !ev.metaKey && !ev.ctrlKey && !ev.altKey)) {
    if (S.modal && !canClose()) return;
    ev.preventDefault();
    actions['open-search']();
  }
});
// CSP forbids inline onerror handlers; hide broken images here instead.
document.addEventListener('error', ev => { if (ev.target.tagName === 'IMG') ev.target.classList.add('broken'); }, true);
window.addEventListener('hashchange', applyRoute);

/* ---------------- polling ---------------- */
let pollTimer = null;
let lastSyncRunning = false;
async function poll(forceRender) {
  clearTimeout(pollTimer);
  let st;
  try {
    st = await api('state', undefined, 15000);
  } catch {
    pollTimer = setTimeout(poll, 3000);
    return;
  }
  let nextDelay = 4000;
  try {
    const first = !S.server;
    const prev = S.server;
    S.server = st;
    const key = catalogKey(st);
    const catalogChanged = key !== S.catalogKey;
    if (catalogChanged) {
      S.catalogKey = key;
      if (first && !S.catalog) {
        S.catalogLoading = true;
        try { render(); } catch (err) { console.error('[render]', err); }
      }
      await loadCatalog();
    }
    if (st.ready !== S.readyVersion) {
      S.readyVersion = st.ready;
      if (!catalogChanged) await refreshReady();
    }
    if (S.modal === 'flash') {
      const p = S.bySlug.get(S.flash.slug);
      if (p && st.fetch.slug === p.slug && st.fetch.done && !p.ready) { p.ready = true; refreshReady(); }
      if (p && p.ready && !S.flash.scanTimer && st.flash.stage === 'idle') startPortScan();
    }
    if (prev && prev.flash.stage !== 'done' && st.flash.stage === 'done') {
      rememberDevice(st.flash);
      if (st.flash.kind === 'flash' && st.flash.slug) recordInstall(st.flash.slug);
      if (st.flash.kind === 'backup' || S.flash.mode === 'backup') BK.list = null;
    }
    const syncFinished = lastSyncRunning && !st.sync.running;
    lastSyncRunning = st.sync.running;
    const r = parseRoute();
    if (first || forceRender || catalogChanged || syncFinished || (prev && prev.language !== st.language)) {
      render();
    } else {
      renderTopRight();
      if (S.modal === 'sync' || S.modal === 'flash') updateModal();
      if (r.name === 'tools') updateRestore();
      if (r.name === 'settings') updateBatch();
    }
    const busy = st.sync.running || st.flash.active || S.modal === 'flash' || (st.batch && st.batch.running);
    nextDelay = busy ? 700 : 4000;
  } catch (err) {
    console.error('[poll]', err);
    S.catalogLoading = false;
    nextDelay = 2000;
  } finally {
    pollTimer = setTimeout(poll, nextDelay);
  }
}

// Start only after all classic <script> tags (community.js, tools.js, ble.js) have executed;
// otherwise a fast /api/state response on Windows WebView2 can invoke render() before
// watchUsb/bleAfterRender exist, aborting poll() while S.catalogLoading is stuck true.
function startApp() {
  applyRoute();
  poll(true);
  setTimeout(() => checkAppUpdate(true), 2500);
  setInterval(() => checkAppUpdate(true), 6 * 3600 * 1000);
}
if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', startApp, { once: true });
} else {
  startApp();
}
