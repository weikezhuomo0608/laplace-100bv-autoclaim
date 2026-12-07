# LAPLACE 100BV 市场自动领取

[![CI](https://github.com/weikezhuomo0608/laplace-100bv-autoclaim/actions/workflows/ci.yml/badge.svg)](https://github.com/weikezhuomo0608/laplace-100bv-autoclaim/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

自动领取 [LAPLACE 100BV 活动页面](https://laplace.live/100bv) 上的货架卡包和基础包的油猴脚本。

> 非官方脚本，与 laplace.live 没有关系。使用前请阅读文末的免责声明。

![面板示意图（模拟页面，非真实活动页）](docs/screenshot.png)

## 功能

- **货架卡包**：货架每 15 分钟刷新一轮，脚本自动领取货架上的全部卡包。
- **基础包**：领取后 5 分钟冷却，冷却结束后自动领取下一次。
- **面板**：右下角的面板显示货架刷新倒计时、货架已领数量、今日各类领取次数和运行日志，可以折叠，也可以拖动。
- **锁屏可用**：锁屏后仍能每秒检查一次页面。电脑不能睡眠。
- **安全**：不访问网络，不加载外部代码，不收集任何数据，只在本地保存设置和统计。

## 安装

1. 在浏览器里安装 [Tampermonkey](https://www.tampermonkey.net/)。
2. 点击下面的安装地址，在弹出的页面里点「安装」。

```
https://raw.githubusercontent.com/weikezhuomo0608/laplace-100bv-autoclaim/main/laplace-100bv-autoclaim.user.js
```

3. 打开 https://laplace.live/100bv ，页面右下角会出现面板。

支持 Chrome 和 Edge。Firefox 没有测试过。

## 使用

新安装后脚本处于「仅观察」模式，只识别、不点击。

1. 核对面板：「货架已领」显示当前这一轮已领取的数量，「当前可领」列出现在能领的卡包。
2. 点面板上的「开启自动领取」，脚本开始自动点击。
3. 「今日领取」显示今天各类卡包各领了多少次。点「清零」并再次确认可以重新计数。

脚本会记住开关状态，刷新页面后保持不变。

## 常见问题

**锁屏后还能用吗？**

可以。脚本在后台线程里定时检查页面，锁屏不影响。电脑睡眠或休眠后脚本会停，请检查电源设置。

**面板提示页面变慢了怎么办？**

页面长时间在后台或被最小化时，浏览器会降低页面的刷新频率。把活动页面单独开一个窗口放在前台，不要最小化。

**面板上写着「未识别到卡包」？**

可能是页面改版了。点「复制诊断」，按提示提交 Issue。

**点击后没有变化？**

脚本会重试几次，仍然不行会暂停这一张卡并记一次失败。连续失败多次后会自动停止，点面板上的按钮可以重新开启。

## 隐私

脚本只在你的浏览器里运行：

- 不发送任何网络请求。
- 不加载任何外部代码。
- 设置和今日统计保存在脚本管理器的本地存储里。

## 免责声明

- 本脚本是非官方工具，与 laplace.live 及其运营方没有任何关系。
- 自动操作可能违反网站的使用规则，由此产生的账号风险由使用者自己承担。
- 本脚本按「现状」提供，不附带任何保证。

## 开发

模拟页面测试：

```bash
npm install
npm test
```

在本机上测试会使用系统自带的 Edge。修改脚本后请先运行测试再提交。

## 许可证

[MIT](LICENSE)
