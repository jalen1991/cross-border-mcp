# 国内商品期货策略交易系统（Gemini × Cursor 协作工程）

专为国内商品期货（默认预置 **螺纹钢 RB2705、玻璃 FG2705、纯碱 SA2705、焦煤 JM2705、铁矿石 I2705**）打造的模块化策略回测、本金风控与自动条件单辅助工程。核心回测与风控引擎采用**纯 Python 标准库实现**，解压即跑，零依赖报错。

## 一、5 分钟在 Cursor 中快速启动

1. 解压本压缩包，在 **Cursor** 中打开 `futures_quant_system` 文件夹（Cursor 会自动加载 `.cursorrules` 协作规范）。
2. 打开 Cursor 终端，运行内置样本回测与单元测试：
   ```bash
   python run_backtest.py --contract RB2705 --direction short_only
   python -m unittest discover -s tests -v
   ```
3. 生成**文华随身行 / 博易云 / 快期**自动条件单执行方案：
   ```bash
   python tools/conditional_order_helper.py --contract RB2705 --equity 100000 --risk-pct 1.5 --app wenhua
   ```

## 二、AkShare 历史行情与模拟盘（可选）

Python 3.10+，在本目录运行。内置 `sample_rb2705_1h.csv` 只是演示样本，不能代表真实市场。
下载历史数据时才需要安装可选依赖：
```bash
python -m pip install -r requirements.txt
python tools/fetch_akshare_data.py
```

默认从 AkShare 的新浪接口获取 **指定月份合约** `RB2705`、`FG2705` 的日线与 60 分钟线，
写入 `data/{rb2705,fg2705}_{1d,1h}.csv`，列为 `date,open,high,low,close,volume`。
不拼接主连、不替换内置样本。可用 `--contract FG2705 --period 1h` 单独下载，
或用 `--output-dir` 指定快照目录。按北京时间过滤未收盘的记录（日线 15:00，小时线按源端结束时间，含夜盘）。
时间冲突、价格异常或不足 30 根会报错；下载失败请勿把原有文件当作新数据。

示例：统一截至 2026-12-17 北京时间 15:00。下面两条命令使用当前默认的固定 1 手和 500 元止损上限：

```bash
python tools/fetch_akshare_data.py --through 2026-12-17
python run_backtest.py --contract RB2705 --capital 30000 --csv data/rb2705_1h.csv --out-csv backtest_trades_rb2705_1h.csv
python run_backtest.py --contract FG2705 --capital 30000 --csv data/fg2705_1h.csv --out-csv backtest_trades_fg2705_1h.csv
```

日线将输入和输出文件名中的 `1h` 换为 `1d`。`--through` 只限制截止时间，不保证上游保留全部历史。
手续费和滑点为估算，跳空时实际损失可能超出预算。入场按信号当根收盘价加减滑点，小时线夏普仍沿用日线年化口径。
做参数比较前应结合逐笔结果复核，不应将回测视为实盘收益。

### V2：3 万元、RB2705 小时线、固定 1 手

- 止损和止盈先按上一根收盘后的价位检查；同一根同时触及两者时按止损成交。只有未平仓时，才在本根收盘后更新下一根的移动止损。
- `--fixed-lots 1` 为默认值。单手止损金额超过 `--max-loss-rmb`（默认 500 元）时跳过该信号；传入 `--fixed-lots 0` 才恢复百分比手数。
- 浮盈达到初始止损距离的 `--trailing-trigger-r`（默认 1.2）后，止损先移到开仓价，再按 ATR 收紧。
- 做空信号改为趋势向下、EMA20 承压、RSI 超买、阴线确认和成交量不低于前一根同时成立，并默认使用上一交易日 EMA20 过滤。
- 样本外验收：

```bash
python tools/walk_forward.py --csv data/rb2705_1h.csv
```

`data/rb2705_60m.csv` 存在时会优先使用。工具在 2026 年 5–9 月筛选参数，再原样用于 2026 年 10–12 月的 1 跳和 2 跳测试。

锁定参数后的诊断不再搜索新参数：

```bash
python tools/signal_funnel.py --csv data/rb2705_60m.csv
python tools/blind_validation.py --refresh
```

漏斗按 60 分钟趋势、日线过滤、反抽与 RSI、收阴转弱、500 元止损五层统计。盲测使用止损 1.8 倍 ATR、RSI 55、跟踪门槛 1.2R、固定 1 手和 500 元上限。新浪 `RB0` 的 60 分钟接口大约只有 1000 根；`rb_main_60m.csv` 是近两年月份合约按上一交易日成交量、并且只向更远月份切换拼成的不复权序列，和原始 `RB0` 分开列出。

### 可选：产业基本面红绿灯

默认关闭，关闭时报告和成交明细与之前完全相同。打开后，只在风控已批准开空时再检查一次基本面，不改变信号、手数或止损：

```bash
cp data/fundamentals_rb_template.csv data/fundamentals_rb.csv   # 填入每周现货、库存、现金成本
python run_backtest.py --csv data/rb2705_60m.csv --capital 30000 --rsi-threshold 55 --use-fundamentals
python live/tqsdk_runner.py --use-fundamentals
```

以下任一条件成立就拦截开空：基差率 `(现货-期货)/期货` 超过 6%；期货低于现金成本的 95%；连续去库至少 3 周且基差率超过 3%。
每根 K 线只使用发布时间不晚于该 K 线时间的最近一条记录。`date` 只写日期时按当天 15:00 后可用；盘中发布的数据请写到具体时刻。
没有 CSV、该时间之前没有记录，或某条规则缺字段时，放行并记为 `missing_data`。报告会列出红灯拦截次数和缺数据放行次数。

- **导入真实 CSV 回测**：从文华/博易/天勤导出含 `date,open,high,low,close,volume` 列的 CSV，运行：
  ```bash
  python run_backtest.py --contract FG2705 --csv your_fg2705.csv --capital 100000
  ```
- **天勤量化 (TqSdk) 模拟盘运行**：另行安装 `python -m pip install tqsdk`，设置环境变量 `TQ_USER`、`TQ_PASSWORD` 后运行：
  ```bash
  python live/tqsdk_runner.py
  ```
  账号和密码只从这两个环境变量读取。在 Cursor 云端运行时，请配置到 Dashboard 的 Secrets，不要写进代码或聊天。
  模拟盘使用与回测相同的锁定参数：止损 1.8 倍 ATR、RSI 55、跟踪门槛 1.2R、固定 1 手、单笔上限 500 元、TqSim 资金 3 万元。
  K 线时间会换算成北京时间收盘时刻，与回测 CSV 口径一致，日线 EMA20 滤网据此划分交易日；启动时读取 1000 根历史 K 线预热指标。
  TqSdk 小时线的切分方式可能与新浪不同，同一时段的信号仍需在模拟盘里对照核实。

## 三、推荐的 Gemini + Cursor 协作指令（直接发给 Cursor Composer）

- **新增策略**：*"请参考 `strategies/rally_short.py`，新增一个 `strategies/boll_rsi.py` 策略，并接入 `run_backtest.py` 和单元测试。"*
- **参数敏感性网格**：*"请新增 `tools/grid_search.py`，对 `stop_atr_mult` 和 `rsi_threshold` 做样本内外参数稳健性检验，输出最优稳健区间。"*
