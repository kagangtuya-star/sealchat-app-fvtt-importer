# FVTT 导入助手

独立 Channel App，通过 `sealchat.app.sealchat-vtt` 的 `import.*` RPC 写入世界级 VTT，不直接访问其存储。需要支持 Channel App Interop 的宿主、配套 VTT、导入调用与图片上传授权。运行者需要有世界管理权限和当前频道的写权限。

![以潮汐遗迹示例世界展示地图、角色和导入选项](docs/screenshots/selection.webp)

## 发布与更新

发布 GitHub Release（标签如 `v0.1.0`）后，Actions 自动测试并上传 ZIP 和[更新清单](https://github.com/kagangtuya-star/sealchat-app-fvtt-importer/releases/latest/download/sealchat-app.json)。私有仓库不支持匿名拉取，可登录下载 ZIP 手动安装。请先安装[配套 VTT](https://github.com/kagangtuya-star/sealchat-app-sealvtt/releases/latest)。

## 使用

1. 在目标频道打开导入助手，确认右上角的 VTT 实例。使用 HTTPS 或 localhost。
2. 打开或拖入包含 `world.json` 或 `module.json` 的一个解压目录。只在浏览器中读取数据库和图片，不运行包内脚本，不自动下载外部资源。不要选择整个硬盘或包含无关私有文件的目录。
3. 左侧复选框勾选整棵子树。点击文件夹名只筛选列表，不会清掉其他文件夹的选择。仅导入部分内容时，先取消数据源的勾选。世界包默认选世界数据，合集和 Adventure 可另选；纯模组默认选中全部。
4. 在右侧查看网格、墙体、灯光或角色信息。缺图可补充资源目录或单独定位图片；缺图地图跳过，缺图角色可在设置中启用占位图。确认前景是否需要合成，避免把屋顶永久盖在场景上。
5. 点击「开始导入」。角色先于地图入库，放置场景棋子时自动选择同来源的关联角色。先确认角色图齐全，缺少模板或越界的棋子会跳过。开启动态视野后，需要 GM 分配共享视野才能让玩家看见场景。
6. 切换到 VTT 的地图库或棋子库查看。不会自动切换当前地图。角色是 VTT 棋子模板，不是完整的规则角色卡。HP 与临时 HP 默认私密；有独立立绘时，世界管理者可在编辑模板中查看。

导入助手只选择世界级 VTT 实例。地图、棋子库、文件夹和地图初始场景（网格、墙、灯及勾选放置的棋子）由该实例的所有频道共享。切图不改动模板；首次编辑后，该频道单独保存场景进度。同一实例按包 ID、数据来源、类型和文档 ID 去重；重复导入不会覆盖既有编辑，也不会因重新勾选配置而补放棋子。

![列表视图中核对场景尺寸、墙体和灯光](docs/screenshots/preview.webp)

## 边界

- 支持 NeDB、LevelDB 的世界数据、Scene / Actor 合集和内联 Adventure。仅创建选中内容的祖先目录；同一路径合并，不复制空文件夹。地图、角色目录分开，最多 5 层，每层名称最多 64 字，每库最多 100 个文件夹。
- 支持 PNG、JPEG、WebP、GIF。图片按文件头识别；静态 PNG/JPEG 尝试压缩为 WebP，只有体积变小时才替换。单附件不超过 16 MiB、64 MP，宿主还可能有更低限额。开启压缩时，超出上传大小限制的静态 PNG/JPEG/WebP 会再压缩一次，必要时等比缩小底图，场景尺寸、网格和墙体坐标不变。一次处理一张图片，最多三个上传任务，当前会话按内容去重。
- 失败条目会标明步骤和错误码，可在右侧预览查看完整原因。`PAYLOAD_TOO_LARGE` 表示图片或数据仍超限，可重新定位较小图片后重试。写入结果不明确时会先查询 VTT，避免重复创建。
- 保留场景尺寸、网格偏移、距离与单位。六边形网格、方向墙、门锁、穿墙光等不能完全等价转换，需按预览提示核对。负光源停用。不会移植运行脚本、规则效果、全部瓦片、日志、音乐或动画。
- 每图最多 150 枚棋子，墙与光源合计最多 1600 个，另受序列化体积和实例存储配额限制。分块提交完成前地图不出现在库里。草稿过期、重启或请求失败时可重试；暂停和取消在任务边界生效，不撤回已经提交的素材或已上传的附件。

## 本地开发

在 `sealchat-workspace` 根目录使用支持 `--workspace` 和 Interop 的本地 CLI：

```sh
npm run sealchat -- app dev apps --workspace --port 5267
npm run sealchat -- app test apps --workspace --json
FVTT_SAMPLES=/mnt/e/tmp/fvtt-data-demo node --test apps/sealchat-fvtt-importer/dev/samples.test.mjs
node apps/dev/import.test.mjs ../../../go/sealchat/tools/sealchat-cli/dist/cli/bin.mjs
```

打开 Dev Host 的 `/?client=alice&instance=importer` 或 `/?client=alice&instance=vtt`。`bob` 是普通成员。宿主重启会重置模拟世界；上传文件仍留在本地 `.sealchat-dev`。联合测试使用模拟附件 URL，实际图片上传需通过浏览器验证。
