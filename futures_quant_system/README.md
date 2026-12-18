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

## 二、接入真实历史 K 线与实盘（可选）

安装可选数据与交易依赖：
```bash
pip install -r requirements.txt
```

- **导入真实 CSV 回测**：从文华/博易/天勤导出含 `date,open,high,low,close,volume` 列的 CSV，运行：
  ```bash
  python run_backtest.py --contract FG2705 --csv your_fg2705.csv --capital 100000
  ```
- **天勤量化 (TqSdk) 模拟盘运行**：设置环境变量 `TQ_USER`、`TQ_PASSWORD` 后运行：
  ```bash
  python live/tqsdk_runner.py
  ```

## 三、推荐的 Gemini + Cursor 协作指令（直接发给 Cursor Composer）

- **拉取真实行情**：*"请新增 `tools/fetch_akshare_data.py`，用 akshare 拉取 `RB2705` 和 `FG2705` 的日线与 60 分钟 K 线并保存为 `data/` 下的标准 CSV 格式。"*
- **新增策略**：*"请参考 `strategies/rally_short.py`，新增一个 `strategies/boll_rsi.py` 策略，并接入 `run_backtest.py` 和单元测试。"*
- **参数敏感性网格**：*"请新增 `tools/grid_search.py`，对 `stop_atr_mult` 和 `rsi_threshold` 做样本内外参数稳健性检验，输出最优稳健区间。"*
