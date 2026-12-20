## 1. 总体架构

```diagram-svg 从两种题源到一份冻结版本
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 526" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, Microsoft YaHei, sans-serif">
<title>从两种题源到一份冻结版本</title>
<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="#23624f"/></marker></defs>
<rect x="4" y="5" width="1072" height="116" rx="16" fill="#f6f9fa" stroke="#dae6eb"/>
<rect x="4" y="160" width="1072" height="184" rx="16" fill="#f4f8f4" stroke="#d2e2d8"/>
<rect x="4" y="385" width="1072" height="136" rx="16" fill="#f5f7f3" stroke="#d2e2d8"/>
<text x="74" y="55" text-anchor="middle" font-size="19" fill="#265979" font-weight="700">输入</text>
<text x="74" y="80" text-anchor="middle" font-size="14" fill="#466459" font-weight="500">题源与操作</text>
<text x="74" y="241" text-anchor="middle" font-size="20" fill="#23624f" font-weight="700">Web</text>
<text x="74" y="266" text-anchor="middle" font-size="14" fill="#466459" font-weight="500">业务与权限</text>
<text x="74" y="445" text-anchor="middle" font-size="16" fill="#23624f" font-weight="700">PostgreSQL</text>
<text x="74" y="469" text-anchor="middle" font-size="14" fill="#466459" font-weight="600" font-family="SFMono-Regular,Consolas,monospace">web/main</text>
<rect x="153" y="23" width="287" height="80" rx="12" fill="#eaf3f9" stroke="#aecbda"/><text x="296.5" y="55" text-anchor="middle" font-size="18" fill="#265979" font-weight="700">离线制题 · CLI</text><text x="296.5" y="81" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">题面、环境、脚本与 AI 建议</text>
<rect x="459" y="23" width="287" height="80" rx="12" fill="#eaf3f9" stroke="#aecbda"/><text x="602.5" y="55" text-anchor="middle" font-size="18" fill="#265979" font-weight="700">运行取样 · Agent</text><text x="602.5" y="81" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">从 agent/main 读取已结算任务</text>
<rect x="765" y="23" width="287" height="80" rx="12" fill="#eaf3f9" stroke="#aecbda"/><text x="908.5" y="55" text-anchor="middle" font-size="18" fill="#265979" font-weight="700">管理界面 · Web</text><text x="908.5" y="81" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">建集、标注、复核、发布</text>
<path d="M296 103 V183" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="256" y="130" width="80" height="23" rx="6" fill="#fff" stroke="none"/><text x="296" y="147" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">导入脚本</text>
<path d="M602 103 V183" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="553" y="130" width="98" height="23" rx="6" fill="#fff" stroke="none"/><text x="602" y="147" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">内部 HTTP</text>
<path d="M909 103 V183" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="864" y="130" width="90" height="23" rx="6" fill="#fff" stroke="none"/><text x="909" y="147" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">管理 API</text>
<rect x="153" y="184" width="899" height="37" rx="8" fill="#23624f" stroke="none"/>
<text x="602" y="209" text-anchor="middle" font-size="16" fill="#fff" font-weight="650">EvalOps  ·  校验租户、工作区、操作人和来源权限</text>
<path d="M252 221 V243" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<path d="M486 221 V243" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<path d="M720 221 V243" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<path d="M954 221 V243" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="153" y="244" width="198" height="80" rx="12" fill="#e8f3ed" stroke="#9cc4b1"/><text x="252" y="276" text-anchor="middle" font-size="18" fill="#23624f" font-weight="700">候选样本库</text><text x="252" y="302" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">固定 Case 与题源版本</text>
<rect x="387" y="244" width="198" height="80" rx="12" fill="#e8f3ed" stroke="#9cc4b1"/><text x="486" y="276" text-anchor="middle" font-size="18" fill="#23624f" font-weight="700">评测集管理</text><text x="486" y="302" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">按集合新增成员</text>
<rect x="621" y="244" width="198" height="80" rx="12" fill="#fcf3e4" stroke="#dec19b"/><text x="720" y="276" text-anchor="middle" font-size="18" fill="#905316" font-weight="700">金标准复核</text><text x="720" y="302" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">分开保存建议与签认</text>
<rect x="855" y="244" width="198" height="80" rx="12" fill="#e8f3ed" stroke="#9cc4b1"/><text x="954" y="276" text-anchor="middle" font-size="18" fill="#23624f" font-weight="700">版本管理</text><text x="954" y="302" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">预检、冻结与重载</text>
<path d="M351 284 h34" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<path d="M585 284 h34" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<path d="M819 284 h34" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<path d="M252 324 V409" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<path d="M486 324 V409" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<path d="M720 324 V409" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<path d="M954 324 V409" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="207" y="354" width="90" height="23" rx="6" fill="#fff" stroke="none"/><text x="252" y="371" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">写入或复用</text>
<rect x="441" y="354" width="90" height="23" rx="6" fill="#fff" stroke="none"/><text x="486" y="371" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">关联题源</text>
<rect x="675" y="354" width="90" height="23" rx="6" fill="#fff" stroke="none"/><text x="720" y="371" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">按成员修订</text>
<rect x="909" y="354" width="90" height="23" rx="6" fill="#fff" stroke="none"/><text x="954" y="371" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">按版本固定</text>
<rect x="153" y="410" width="198" height="80" rx="12" fill="#e8f3ed" stroke="#9cc4b1"/><text x="252" y="442" text-anchor="middle" font-size="18" fill="#23624f" font-weight="700">题源与批次</text><text x="252" y="468" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">case · import_batch</text>
<rect x="387" y="410" width="198" height="80" rx="12" fill="#e8f3ed" stroke="#9cc4b1"/><text x="486" y="442" text-anchor="middle" font-size="18" fill="#23624f" font-weight="700">集合与成员</text><text x="486" y="468" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">set · set_member</text>
<rect x="621" y="410" width="198" height="80" rx="12" fill="#fcf3e4" stroke="#dec19b"/><text x="720" y="442" text-anchor="middle" font-size="18" fill="#905316" font-weight="700">判定稿与复核记录</text><text x="720" y="468" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">gold_revision · gold_review</text>
<rect x="855" y="410" width="198" height="80" rx="12" fill="#e8f3ed" stroke="#9cc4b1"/><text x="954" y="442" text-anchor="middle" font-size="18" fill="#23624f" font-weight="700">冻结清单与明细</text><text x="954" y="468" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">set_release · 成员快照</text>
<text x="603" y="511" text-anchor="middle" font-size="14" fill="#466459" font-weight="500">管理数据由 Web 写入。运行原文与轨迹留在 Agent 库，回看时重新验权。</text>
</svg>
```

**同一道销售额问题**可以同时进入搜索集与回答集。搜索集检查 Agent 是否先追问口径，回答集检查确认收入的金额。两次入集各有一个 `membership_id`，分别保存预期和签认。

## 2. 数据库 ER 图

`web/main` 从 `0013` 升至 `0014_evalops_sets`，扩展候选表，新增 10 张表。图中列出关键字段，省略公共的租户、工作区和审计列。箭头由被引用表指向引用表，N 表示零至多条。PK 为主键，FK 为外键，U 为唯一约束。

```diagram-svg ER ①  ·  题源复用、入集与导入回执
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 596" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, Microsoft YaHei, sans-serif">
<title>ER ①  ·  题源复用、入集与导入回执</title>
<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="#23624f"/></marker></defs>
<rect x="12" y="16" width="292" height="242" rx="12" fill="#fff" stroke="#aecbda"/><rect x="13" y="17" width="290" height="62" rx="11" fill="#eaf3f9" stroke="none"/><text x="26" y="40" text-anchor="start" font-size="15" fill="#265979" font-weight="700">候选题源 · 复用已有表</text><text x="26" y="64" text-anchor="start" font-size="15" fill="#265979" font-weight="650" font-family="SFMono-Regular,Consolas,monospace">evalops_case</text><text x="27" y="102" text-anchor="start" font-size="12" fill="#265979" font-weight="700">PK</text><text x="74" y="102" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">case_id</text><text x="291" y="102" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M25 111 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="130" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="130" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">case_version</text><text x="291" y="130" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M25 139 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="158" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="158" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">source_kind</text><text x="291" y="158" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M25 167 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="186" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="186" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">task_id</text><text x="291" y="186" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M25 195 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="214" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="214" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">source_revision</text><text x="291" y="214" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M25 223 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="242" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="242" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">payload</text><text x="291" y="242" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">jsonb</text>
<rect x="394" y="16" width="292" height="242" rx="12" fill="#fff" stroke="#9cc4b1"/><rect x="395" y="17" width="290" height="62" rx="11" fill="#e8f3ed" stroke="none"/><text x="408" y="40" text-anchor="start" font-size="15" fill="#23624f" font-weight="700">集合成员 · 一次入集</text><text x="408" y="64" text-anchor="start" font-size="15" fill="#23624f" font-weight="650" font-family="SFMono-Regular,Consolas,monospace">evalops_set_member</text><text x="409" y="102" text-anchor="start" font-size="12" fill="#23624f" font-weight="700">PK</text><text x="456" y="102" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">membership_id</text><text x="673" y="102" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M407 111 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="130" text-anchor="start" font-size="12" fill="#23624f" font-weight="700">FK</text><text x="456" y="130" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">set_id</text><text x="673" y="130" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M407 139 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="158" text-anchor="start" font-size="12" fill="#23624f" font-weight="700">FK</text><text x="456" y="158" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">case_id</text><text x="673" y="158" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M407 167 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="186" text-anchor="start" font-size="12" fill="#23624f" font-weight="700">FK</text><text x="456" y="186" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">case_version</text><text x="673" y="186" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M407 195 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="214" text-anchor="start" font-size="12" fill="#23624f" font-weight="700"></text><text x="456" y="214" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">partition</text><text x="673" y="214" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M407 223 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="242" text-anchor="start" font-size="12" fill="#23624f" font-weight="700"></text><text x="456" y="242" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">visible_input</text><text x="673" y="242" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">jsonb</text>
<rect x="776" y="16" width="292" height="242" rx="12" fill="#fff" stroke="#9cc4b1"/><rect x="777" y="17" width="290" height="62" rx="11" fill="#e8f3ed" stroke="none"/><text x="790" y="40" text-anchor="start" font-size="15" fill="#23624f" font-weight="700">评测集 · 当前版本</text><text x="790" y="64" text-anchor="start" font-size="15" fill="#23624f" font-weight="650" font-family="SFMono-Regular,Consolas,monospace">evalops_set</text><text x="791" y="102" text-anchor="start" font-size="12" fill="#23624f" font-weight="700">PK</text><text x="838" y="102" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">set_id</text><text x="1055" y="102" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M789 111 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="130" text-anchor="start" font-size="12" fill="#23624f" font-weight="700"></text><text x="838" y="130" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">version</text><text x="1055" y="130" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M789 139 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="158" text-anchor="start" font-size="12" fill="#23624f" font-weight="700"></text><text x="838" y="158" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">revision</text><text x="1055" y="158" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M789 167 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="186" text-anchor="start" font-size="12" fill="#23624f" font-weight="700"></text><text x="838" y="186" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">status</text><text x="1055" y="186" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M789 195 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="214" text-anchor="start" font-size="12" fill="#23624f" font-weight="700"></text><text x="838" y="214" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">plan</text><text x="1055" y="214" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">jsonb</text><path d="M789 223 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="242" text-anchor="start" font-size="12" fill="#23624f" font-weight="700"></text><text x="838" y="242" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">invocation</text><text x="1055" y="242" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">jsonb</text>
<rect x="12" y="338" width="292" height="242" rx="12" fill="#fff" stroke="#aecbda"/><rect x="13" y="339" width="290" height="62" rx="11" fill="#eaf3f9" stroke="none"/><text x="26" y="362" text-anchor="start" font-size="15" fill="#265979" font-weight="700">离线导入 · 批次回执</text><text x="26" y="386" text-anchor="start" font-size="15" fill="#265979" font-weight="650" font-family="SFMono-Regular,Consolas,monospace">evalops_import_batch</text><text x="27" y="424" text-anchor="start" font-size="12" fill="#265979" font-weight="700">PK</text><text x="74" y="424" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">batch_id</text><text x="291" y="424" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M25 433 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="452" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="452" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">package_id</text><text x="291" y="452" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M25 461 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="480" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="480" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">package_revision</text><text x="291" y="480" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M25 489 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="508" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="508" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">content_digest</text><text x="291" y="508" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M25 517 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="536" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="536" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">plan_digest</text><text x="291" y="536" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M25 545 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="564" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="564" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">receipt</text><text x="291" y="564" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">jsonb</text>
<rect x="394" y="338" width="292" height="242" rx="12" fill="#fff" stroke="#dec19b"/><rect x="395" y="339" width="290" height="62" rx="11" fill="#fcf3e4" stroke="none"/><text x="408" y="362" text-anchor="start" font-size="15" fill="#905316" font-weight="700">可选的 AI 建议</text><text x="408" y="386" text-anchor="start" font-size="15" fill="#905316" font-weight="650" font-family="SFMono-Regular,Consolas,monospace">evalops_gold_proposal</text><text x="409" y="424" text-anchor="start" font-size="12" fill="#905316" font-weight="700">PK</text><text x="456" y="424" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">proposal_id</text><text x="673" y="424" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M407 433 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="452" text-anchor="start" font-size="12" fill="#905316" font-weight="700">FK</text><text x="456" y="452" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">membership_id</text><text x="673" y="452" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M407 461 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="480" text-anchor="start" font-size="12" fill="#905316" font-weight="700">FK</text><text x="456" y="480" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">batch_id</text><text x="673" y="480" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M407 489 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="508" text-anchor="start" font-size="12" fill="#905316" font-weight="700"></text><text x="456" y="508" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">material_digest</text><text x="673" y="508" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M407 517 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="536" text-anchor="start" font-size="12" fill="#905316" font-weight="700"></text><text x="456" y="536" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">payload</text><text x="673" y="536" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">jsonb</text><path d="M407 545 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="564" text-anchor="start" font-size="12" fill="#905316" font-weight="700"></text><text x="456" y="564" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">checks</text><text x="673" y="564" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">jsonb</text>
<rect x="776" y="338" width="292" height="242" rx="12" fill="#fff" stroke="#9cc4b1"/><rect x="777" y="339" width="290" height="62" rx="11" fill="#e8f3ed" stroke="none"/><text x="790" y="362" text-anchor="start" font-size="15" fill="#23624f" font-weight="700">集合变更 · 请求回执</text><text x="790" y="386" text-anchor="start" font-size="15" fill="#23624f" font-weight="650" font-family="SFMono-Regular,Consolas,monospace">evalops_set_change</text><text x="791" y="424" text-anchor="start" font-size="12" fill="#23624f" font-weight="700">PK</text><text x="838" y="424" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">change_id</text><text x="1055" y="424" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M789 433 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="452" text-anchor="start" font-size="12" fill="#23624f" font-weight="700">FK</text><text x="838" y="452" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">set_id</text><text x="1055" y="452" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M789 461 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="480" text-anchor="start" font-size="12" fill="#23624f" font-weight="700"></text><text x="838" y="480" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">revision</text><text x="1055" y="480" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M789 489 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="508" text-anchor="start" font-size="12" fill="#23624f" font-weight="700"></text><text x="838" y="508" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">request_id</text><text x="1055" y="508" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M789 517 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="536" text-anchor="start" font-size="12" fill="#23624f" font-weight="700"></text><text x="838" y="536" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">action</text><text x="1055" y="536" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M789 545 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="564" text-anchor="start" font-size="12" fill="#23624f" font-weight="700"></text><text x="838" y="564" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">receipt</text><text x="1055" y="564" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">jsonb</text>
<path d="M304 138 H392" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="318.5" y="108" width="61" height="23" rx="6" fill="#fff" stroke="none"/><text x="349" y="125" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">1 → N</text>
<path d="M776 138 H688" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="700.5" y="108" width="61" height="23" rx="6" fill="#fff" stroke="none"/><text x="731" y="125" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">N ← 1</text>
<path d="M540 258 V336" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="468.5" y="287" width="143" height="23" rx="6" fill="#fff" stroke="none"/><text x="540" y="304" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">1 → N  ·  关联建议</text>
<path d="M922 258 V336" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="850" y="287" width="144" height="23" rx="6" fill="#fff" stroke="none"/><text x="922" y="304" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">1 → N  ·  记录操作</text>
<path d="M304 459 H392" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="318.5" y="429" width="61" height="23" rx="6" fill="#fff" stroke="none"/><text x="349" y="446" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">1 → N</text>
</svg>
```

成员通过 `case_id + case_version` 选定题面。同一集合内，一道题只能有一个有效成员。移出后再加入会获得新的成员 ID。每个导入批次对每个成员最多追加一份建议。

```diagram-svg ER ②  ·  冻结成员与签认稿的绑定关系
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 680" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, Microsoft YaHei, sans-serif">
<title>ER ②  ·  冻结成员与签认稿的绑定关系</title>
<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="#23624f"/></marker></defs>
<rect x="12" y="16" width="292" height="242" rx="12" fill="#fff" stroke="#9cc4b1"/><rect x="13" y="17" width="290" height="62" rx="11" fill="#e8f3ed" stroke="none"/><text x="26" y="40" text-anchor="start" font-size="15" fill="#23624f" font-weight="700">集合成员 · 一次入集</text><text x="26" y="64" text-anchor="start" font-size="15" fill="#23624f" font-weight="650" font-family="SFMono-Regular,Consolas,monospace">evalops_set_member</text><text x="27" y="102" text-anchor="start" font-size="12" fill="#23624f" font-weight="700">PK</text><text x="74" y="102" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">membership_id</text><text x="291" y="102" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M25 111 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="130" text-anchor="start" font-size="12" fill="#23624f" font-weight="700">FK</text><text x="74" y="130" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">set_id</text><text x="291" y="130" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M25 139 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="158" text-anchor="start" font-size="12" fill="#23624f" font-weight="700">FK</text><text x="74" y="158" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">case_id</text><text x="291" y="158" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M25 167 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="186" text-anchor="start" font-size="12" fill="#23624f" font-weight="700">FK</text><text x="74" y="186" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">case_version</text><text x="291" y="186" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M25 195 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="214" text-anchor="start" font-size="12" fill="#23624f" font-weight="700"></text><text x="74" y="214" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">partition</text><text x="291" y="214" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M25 223 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="242" text-anchor="start" font-size="12" fill="#23624f" font-weight="700"></text><text x="74" y="242" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">visible_input</text><text x="291" y="242" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">jsonb</text>
<rect x="394" y="16" width="292" height="242" rx="12" fill="#fff" stroke="#dec19b"/><rect x="395" y="17" width="290" height="62" rx="11" fill="#fcf3e4" stroke="none"/><text x="408" y="40" text-anchor="start" font-size="15" fill="#905316" font-weight="700">金标准 · 当前指针</text><text x="408" y="64" text-anchor="start" font-size="15" fill="#905316" font-weight="650" font-family="SFMono-Regular,Consolas,monospace">evalops_gold_standard</text><text x="409" y="102" text-anchor="start" font-size="12" fill="#905316" font-weight="700">PK</text><text x="456" y="102" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">gold_id</text><text x="673" y="102" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M407 111 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="130" text-anchor="start" font-size="12" fill="#905316" font-weight="700">FK U</text><text x="456" y="130" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">membership_id</text><text x="673" y="130" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M407 139 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="158" text-anchor="start" font-size="12" fill="#905316" font-weight="700"></text><text x="456" y="158" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">review_status</text><text x="673" y="158" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M407 167 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="186" text-anchor="start" font-size="12" fill="#905316" font-weight="700"></text><text x="456" y="186" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">review_round</text><text x="673" y="186" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M407 195 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="214" text-anchor="start" font-size="12" fill="#905316" font-weight="700">FK</text><text x="456" y="214" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">current_revision</text><text x="673" y="214" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M407 223 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="242" text-anchor="start" font-size="12" fill="#905316" font-weight="700">FK</text><text x="456" y="242" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">confirmed_review_id</text><text x="673" y="242" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text>
<rect x="776" y="16" width="292" height="242" rx="12" fill="#fff" stroke="#dec19b"/><rect x="777" y="17" width="290" height="62" rx="11" fill="#fcf3e4" stroke="none"/><text x="790" y="40" text-anchor="start" font-size="15" fill="#905316" font-weight="700">判定稿 · 逐稿追加</text><text x="790" y="64" text-anchor="start" font-size="15" fill="#905316" font-weight="650" font-family="SFMono-Regular,Consolas,monospace">evalops_gold_revision</text><text x="791" y="102" text-anchor="start" font-size="12" fill="#905316" font-weight="700">PK/FK</text><text x="838" y="102" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">gold_id</text><text x="1055" y="102" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M789 111 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="130" text-anchor="start" font-size="12" fill="#905316" font-weight="700">PK</text><text x="838" y="130" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">expectation_revision</text><text x="1055" y="130" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M789 139 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="158" text-anchor="start" font-size="12" fill="#905316" font-weight="700"></text><text x="838" y="158" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">method</text><text x="1055" y="158" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M789 167 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="186" text-anchor="start" font-size="12" fill="#905316" font-weight="700"></text><text x="838" y="186" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">expected</text><text x="1055" y="186" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">jsonb</text><path d="M789 195 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="214" text-anchor="start" font-size="12" fill="#905316" font-weight="700"></text><text x="838" y="214" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">material_snapshot</text><text x="1055" y="214" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">jsonb</text><path d="M789 223 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="242" text-anchor="start" font-size="12" fill="#905316" font-weight="700"></text><text x="838" y="242" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">basis_digest</text><text x="1055" y="242" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text>
<rect x="12" y="338" width="292" height="326" rx="12" fill="#fff" stroke="#aecbda"/><rect x="13" y="339" width="290" height="62" rx="11" fill="#eaf3f9" stroke="none"/><text x="26" y="362" text-anchor="start" font-size="15" fill="#265979" font-weight="700">冻结版本 · 引用评测集</text><text x="26" y="386" text-anchor="start" font-size="15" fill="#265979" font-weight="650" font-family="SFMono-Regular,Consolas,monospace">evalops_set_release</text><text x="27" y="424" text-anchor="start" font-size="12" fill="#265979" font-weight="700">PK/FK</text><text x="74" y="424" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">set_id</text><text x="291" y="424" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M25 433 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="452" text-anchor="start" font-size="12" fill="#265979" font-weight="700">PK</text><text x="74" y="452" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">version</text><text x="291" y="452" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M25 461 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="480" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="480" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">revision</text><text x="291" y="480" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M25 489 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="508" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="508" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">bundle_schema_version</text><text x="291" y="508" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M25 517 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="536" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="536" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">manifest</text><text x="291" y="536" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">jsonb</text><path d="M25 545 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="564" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="564" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">companion</text><text x="291" y="564" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">jsonb</text><path d="M25 573 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="592" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="592" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">content_digest</text><text x="291" y="592" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M25 601 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="620" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="620" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">published_by</text><text x="291" y="620" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M25 629 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="27" y="648" text-anchor="start" font-size="12" fill="#265979" font-weight="700"></text><text x="74" y="648" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">published_at</text><text x="291" y="648" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">timestamptz</text>
<rect x="394" y="338" width="292" height="326" rx="12" fill="#fff" stroke="#aecbda"/><rect x="395" y="339" width="290" height="62" rx="11" fill="#eaf3f9" stroke="none"/><text x="408" y="362" text-anchor="start" font-size="15" fill="#265979" font-weight="700">冻结明细 · 每题一行</text><text x="408" y="386" text-anchor="start" font-size="15" fill="#265979" font-weight="650" font-family="SFMono-Regular,Consolas,monospace">evalops_set_release_member</text><text x="409" y="424" text-anchor="start" font-size="12" fill="#265979" font-weight="700">PK/FK</text><text x="456" y="424" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">set_id</text><text x="673" y="424" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M407 433 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="452" text-anchor="start" font-size="12" fill="#265979" font-weight="700">PK/FK</text><text x="456" y="452" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">version</text><text x="673" y="452" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M407 461 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="480" text-anchor="start" font-size="12" fill="#265979" font-weight="700">PK/FK</text><text x="456" y="480" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">case_id</text><text x="673" y="480" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M407 489 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="508" text-anchor="start" font-size="12" fill="#265979" font-weight="700">FK</text><text x="456" y="508" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">case_version</text><text x="673" y="508" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M407 517 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="536" text-anchor="start" font-size="12" fill="#265979" font-weight="700">FK</text><text x="456" y="536" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">membership_id</text><text x="673" y="536" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M407 545 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="564" text-anchor="start" font-size="12" fill="#265979" font-weight="700">FK</text><text x="456" y="564" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">gold_id</text><text x="673" y="564" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M407 573 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="592" text-anchor="start" font-size="12" fill="#265979" font-weight="700">FK</text><text x="456" y="592" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">expectation_revision</text><text x="673" y="592" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M407 601 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="620" text-anchor="start" font-size="12" fill="#265979" font-weight="700">FK</text><text x="456" y="620" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">review_id</text><text x="673" y="620" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M407 629 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="409" y="648" text-anchor="start" font-size="12" fill="#265979" font-weight="700">FK</text><text x="456" y="648" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">basis_digest</text><text x="673" y="648" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text>
<rect x="776" y="338" width="292" height="326" rx="12" fill="#fff" stroke="#dec19b"/><rect x="777" y="339" width="290" height="62" rx="11" fill="#fcf3e4" stroke="none"/><text x="790" y="362" text-anchor="start" font-size="15" fill="#905316" font-weight="700">复核事件 · 含签认与退回</text><text x="790" y="386" text-anchor="start" font-size="15" fill="#905316" font-weight="650" font-family="SFMono-Regular,Consolas,monospace">evalops_gold_review</text><text x="791" y="424" text-anchor="start" font-size="12" fill="#905316" font-weight="700">PK</text><text x="838" y="424" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">review_id</text><text x="1055" y="424" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M789 433 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="452" text-anchor="start" font-size="12" fill="#905316" font-weight="700">FK</text><text x="838" y="452" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">gold_id</text><text x="1055" y="452" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M789 461 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="480" text-anchor="start" font-size="12" fill="#905316" font-weight="700">FK</text><text x="838" y="480" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">expectation_revision</text><text x="1055" y="480" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">int</text><path d="M789 489 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="508" text-anchor="start" font-size="12" fill="#905316" font-weight="700">FK</text><text x="838" y="508" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">submission_id</text><text x="1055" y="508" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M789 517 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="536" text-anchor="start" font-size="12" fill="#905316" font-weight="700">FK</text><text x="838" y="536" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">basis_digest</text><text x="1055" y="536" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M789 545 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="564" text-anchor="start" font-size="12" fill="#905316" font-weight="700">FK</text><text x="838" y="564" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">material_digest</text><text x="1055" y="564" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M789 573 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="592" text-anchor="start" font-size="12" fill="#905316" font-weight="700"></text><text x="838" y="592" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">actor_id</text><text x="1055" y="592" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">uuid</text><path d="M789 601 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="620" text-anchor="start" font-size="12" fill="#905316" font-weight="700"></text><text x="838" y="620" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">action</text><text x="1055" y="620" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text><path d="M789 629 h266" stroke="#789689" stroke-width=".45" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/><text x="791" y="648" text-anchor="start" font-size="12" fill="#905316" font-weight="700"></text><text x="838" y="648" text-anchor="start" font-size="14" fill="#173e34" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">confidence</text><text x="1055" y="648" text-anchor="end" font-size="13" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">text</text>
<path d="M304 134 H392" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="310.5" y="104" width="77" height="23" rx="6" fill="#fff" stroke="none"/><text x="349" y="121" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">1 → 0..1</text>
<path d="M686 134 H774" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="698.5" y="104" width="65" height="23" rx="6" fill="#fff" stroke="none"/><text x="731" y="121" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">1 → N</text>
<path d="M540 258 V336" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="505.5" y="287" width="69" height="23" rx="6" fill="#fff" stroke="none"/><text x="540" y="304" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">1 → N</text>
<path d="M158 258 V298 H426 V336" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="211" y="268" width="148" height="23" rx="6" fill="#fff" stroke="none"/><text x="285" y="285" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">1 → N  ·  保留成员</text>
<path d="M922 258 V336" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="840.5" y="287" width="163" height="23" rx="6" fill="#fff" stroke="none"/><text x="922" y="304" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">0..1 → N  ·  签认必填</text>
<path d="M675 258 V298 H790 V336" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="697" y="268" width="68" height="23" rx="6" fill="#fff" stroke="none"/><text x="731" y="285" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">1 → N</text>
<path d="M304 500 H392" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="318.5" y="470" width="61" height="23" rx="6" fill="#fff" stroke="none"/><text x="349" y="487" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">1 → N</text>
<path d="M776 500 H688" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="700.5" y="470" width="61" height="23" rx="6" fill="#fff" stroke="none"/><text x="731" y="487" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">N ← 1</text>
</svg>
```

金标准在首次写入复核动作时创建。`current_revision` 指向当前判定稿，`confirmed_review_id` 指向本次签认。冻结明细用 `gold_id + expectation_revision + review_id + basis_digest` 绑定原签认，后续改稿保留旧版的判断依据。

## 3. 核心数据结构与存储规范

多个评测集可以共用一个调用方法。集合用 `set_id` 区分，成员用 `membership_id` 区分，判定稿用 `gold_id + expectation_revision` 定位。新增同类评测集只需新建记录。新增调用方法还要注册协议并补充正文校验。

[集合定义](#section-3) · [集合成员](#section-5) · [金标准与复核](#section-7) · [冻结与重载](#section-10)

下列 TypeScript 类型按 Web 的数据库列和写入代码整理。`&` 表示同一行合并多组字段，`?` 表示 JSON 键可省略，`null` 表示字段可为空。标注 JSONB 的列可以逐层查看内部结构。

### 3.1 评测集定义

`version` 标识交付版本，`revision` 跟踪每次编辑。集合改名或增删题目会更新修订号。冻结后开启下一版，两个编号都会递增。

```typescript 集合主表 · web.evalops_set
type UUID = string; // PostgreSQL uuid
type TimeText = string; // timestamptz 写入 JSON 后的时间字符串
type Digest = string; // 64 位十六进制摘要
type Code = string; // 特征字典 v2 的枚举编码
type Scope = {
  tenant_id: UUID; // 租户
  workspace_id: UUID; // 工作区
  set_id: UUID; // 评测集的稳定身份
};

type SetRow = Scope & {
  import_namespace: string | null; // 导入命名空间，页面新建时为空
  set_key: string | null; // 同一命名空间内的外部集合键
  name: string; // 工作区内唯一的集合名称
  description: string; // 用途简介
  purposes: string[]; // 用途编码，如 regression、benchmark
  sampling_goal: "business" | "capability" | "risk"; // 抽样目标
  tags: string[]; // 集合标签，最多三项
  version: number; // 集合版本，冻结后开下一版时递增
  revision: number; // 编辑修订号，检查并发写入冲突
  status: "draft" | "frozen"; // 草稿或已冻结
  plan: Plan | null; // JSONB 建设计划，手工集合可以为空
  invocation: Invocation; // JSONB 调用协议
  review_policy: ReviewPolicy; // JSONB 复核配置
  created_by: UUID; // 创建人
  created_at: TimeText; // 创建时间
  updated_by: UUID; // 最后修改人
  updated_at: TimeText; // 最后修改时间
};
```

**集合如何安排题量、调用和复核。** 导入时，验证组和测试组配额之和、各主分层配额之和都要等于 `target`。实际题数按有效成员统计。`review_policy.graded` 记录是否分级，具体复核等级还取决于题型、风险、方法和成员环境。

```typescript plan · invocation · review_policy
type Plan = {
  target: number; // 计划成员总量
  validation: number; // 验证组目标
  test: number; // 测试组目标
  strata: Array<{
    // 各主分层的目标
    label: string; // 主分层名称，成员用 stratum 引用
    target: number; // 本层计划题量
    answer_type?: "plain" | "evidence"; // 普通回答或循证回答
  }>;
  coverage?: {
    // 意图分流计划可附加覆盖要求
    primary_categories: number; // 一级分类数
    secondary_scenes: number; // 二级场景数
    minimum_per_scene: number; // 每个场景至少多少题
    basic_per_scene: {
      // 每个场景的基础题配额
      validation: number; // 验证组基础题数
      test: number; // 测试组基础题数
    };
    contrast_pairs: number; // 易混场景对照题的对数
  };
};

type Invocation = {
  method: string; // 已注册的方法标识，或 manual 手工判定
  version: number; // 方法协议版本，对应金标准 method_version
};
type ReviewPolicy = {
  graded?: boolean; // 创建时写入是否分级复核，库默认值为 {}
};
```

#### 查看建集示例 · 意图分流的配额和覆盖要求

以下示例沿用首批公开验证题。为便于对照，示例将同一行的多个 JSONB 列并排展示，最外层的键就是列名。

```json 集合的三列 JSONB
{
  "plan": {
    "target": 150,
    "validation": 90,
    "test": 60,
    "strata": [
      {
        "label": "基础意图",
        "target": 82
      },
      {
        "label": "相近意图",
        "target": 30
      },
      {
        "label": "多轮继承",
        "target": 12
      },
      {
        "label": "多轮切换",
        "target": 12
      },
      {
        "label": "模糊或越界",
        "target": 14
      }
    ],
    "coverage": {
      "primary_categories": 10,
      "secondary_scenes": 41,
      "minimum_per_scene": 3,
      "basic_per_scene": {
        "validation": 1,
        "test": 1
      },
      "contrast_pairs": 15
    }
  },
  "invocation": {
    "method": "route_intent",
    "version": 1
  },
  "review_policy": {
    "graded": true
  }
}
```

### 3.2 评测集成员

同一道题在不同集合中可有不同的标签、执行环境和金标准。成员用 `case_id + case_version` 引用题源，移出再加入会产生新的 `membership_id`。

```typescript 集合成员 · web.evalops_set_member
type CaseKey = {
  case_id: UUID; // 题源身份
  case_version: number; // 固定选入的题源版本
};
type Partition = "validation" | "test"; // 验证组或测试组
type MemberRow = Scope &
  CaseKey & {
    membership_id: UUID; // 这一次入集的身份
    added_by: UUID; // 加入人
    added_at: TimeText; // 加入时间
    added_in_version: number; // 首次出现的集合版本
    removed_by: UUID | null; // 移出人
    removed_at: TimeText | null; // 移出时间，空表示仍在集内
    removed_in_version: number | null; // 移出时的集合版本
    topic_ref: string | null; // 题目来源标识
    origin: string | null; // 取材方式或来源类型
    failure_ref: string | null; // 关联失败案例
    family_id: string | null; // 同一母题的归组键
    family_status: "pending" | "verified"; // 母题归属核验状态
    partition: Partition | "unassigned"; // 分组，草稿可以待分配
    exposure: "unknown" | "clear" | "exposed"; // 曝光情况
    exposure_ref: string | null; // 曝光记录引用
    stratum: string | null; // 主分层
    answer_type: "plain" | "evidence" | null; // 回答题型
    pair_id: string | null; // 对照题组
    dictionary_version: 2; // 特征字典版本
    annotation_revision: number; // 标注修订号
    annotation_status: "pending" | "annotated"; // 标注进度
    labels: Labels; // JSONB 集合内补录或修订的标签
    note: string | null; // 标注备注
    annotated_by: UUID | null; // 标注人
    annotated_at: TimeText | null; // 标注时间
    input_revision: number; // 可见输入修订号
    visible_input: VisibleInput; // JSONB 当前问题和前文
    script_revision: number; // 事件脚本修订号
    script: ScriptEvent[]; // JSONB 按顺序执行的事件数组
    environment_revision: number; // 执行环境修订号
    environment: Environment; // JSONB 回放条件
    material_digest: Digest; // 绑定题面、标签、协议、脚本、环境和资料
    updated_by: UUID; // 最后修改人
    updated_at: TimeText; // 最后修改时间
  };
```

**被测对象能看到什么。** `visible_input` 给出本轮问题和可见前文。只有命中 `script` 中的触发条件，才给出对应的后续交互。记忆检索另需范围、受理时点和查询条件，搜索过程另需工具预算。

```typescript visible_input · script · environment
type VisibleInput = {
  question: string; // 本轮用户问题
  history: Array<{
    // 本轮之前允许被测对象看到的消息
    turn_id: string; // 消息标识，供判定稿引用
    role: "user" | "assistant"; // 发言角色
    text: string; // 消息原文
  }>;
};

type ScriptEvent = {
  when: string; // 触发条件
  action: "reply" | "choose" | "cancel" | "revoke"; // 模拟动作
  value: string; // 触发后给出的回复、选择或操作值
};

// 有建设计划时要求 fixture_refs，手工集也可保存空对象。
type Environment = ReplayEnvironment | Record<string, never>;
type ReplayEnvironment = {
  fixture_refs: string[]; // 执行资料和环境配置引用
  review_level?: "Gold" | "Silver"; // 成员复核等级要求
  scope_ref?: string; // 检索权限范围引用
  timezone?: string; // 业务时区
  as_of?: TimeText; // 本次受理时点
  as_of_ref?: string; // 受理时点的引用键
  snapshots?: Array<{
    // 另行固定的数据快照
    ref: string; // 快照引用键
    as_of: TimeText; // 对应可见时间
  }>;
  tool_budget?: number; // 允许的业务工具调用次数
  retrieval?: {
    // 记忆检索条件
    query: string; // 查询内容
    memory_types: string[]; // 允许检索的记忆类型
    k: number; // 最多返回多少条
  };
  history_status?: "single_turn"; // 整合版中明确确认没有前文
};
```

**同名字段的区别。** `labels.environment` 是一组环境特征标签，成员的 `environment` 列保存回放配置。读取时先取题源特征，再用 `labels` 中同名字段覆盖，最后计算历史对话轮数。

```typescript labels · 成员标注与逐指标核对
type Labels = {
  scene?: Code | null; // 主业务场景
  scenarios?: Code[] | null; // 场景列表，首项与主场景一致
  domain?: Code | null; // 业务域
  difficulty?: Code | null; // 难度等级 L1 至 L4
  memory_dependency?: Code | null; // 需使用的历史记忆
  context_dependency?: Code | null; // 前文依赖
  tool_dependency?: Code | null; // 工具依赖
  skill_dependency?: Code | null; // 技能依赖
  requested_outputs?: Code[] | null; // 期望交付物
  risk?: Code[] | null; // 风险标签
  environment?: Code[] | null; // 环境特征，如 normal、missing
  subsystems?: Code[] | null; // 涉及的系统
  period_given?: boolean | null; // 是否给定统计期间
  scope_given?: boolean | null; // 是否给定统计范围
  dimensions?: string[] | null; // 分析维度
  involves_metric?: boolean | null; // 是否涉及业务指标
  mentions_metric?: boolean | null; // 本轮是否直接提到指标
  metric_terms?: string[] | null; // 用户本轮使用的指标原词
  specifies_definition?: boolean | null; // 是否指定口径
  metric_checks?: MetricCheck[] | null; // 每个指标单独核对
};

type MetricCheck = {
  subject: string; // 核对的指标名称
  origin: Code | null; // 来自本轮原话或前文
  metric_exists: boolean | null; // 目录中是否有这个指标
  definition_exists: boolean | null; // 是否有可用定义
  definition_count: number | null; // 可选定义数
  executable: boolean | null; // 当前口径能否执行
  ambiguous: boolean | null; // 是否需要消歧
  conflict: boolean | null; // 是否存在口径冲突
  conflict_sources: string[] | null; // 产生冲突的来源
};
```

#### 查看入集示例 · “换到华南，这项是多少？”

前文给出品牌、月份和指标，本轮只换地区。刚导入时成员标注是空对象，原始特征仍保存在题源中。

```json 成员的四列 JSONB
{
  "visible_input": {
    "question": "换到华南，这项是多少？",
    "history": [
      {
        "turn_id": "prev-1",
        "role": "user",
        "text": "行野华东区 2025 年 11 月的支付 GMV 我看到了，接下来也按这个月、这个指标看。"
      }
    ]
  },
  "labels": {},
  "environment": {
    "fixture_refs": ["J-41-v1"]
  },
  "script": []
}
```

### 3.3 金标准及版本

**一条成员关系最多对应一个金标准。** 导入候选建议时，建议直接关联成员。第一次写入复核操作才建立金标准主记录。主记录保存当前稿号和确认记录，正文按稿次另存。

```typescript 金标准身份 · web.evalops_gold_standard
type ReviewStatus = "pending" | "submitted" | "returned" | "confirmed";
type GoldRow = Scope & {
  gold_id: UUID; // 金标准身份，跨稿次保持不变
  membership_id: UUID; // 唯一指向某次入集
  created_in_version: number; // 首次复核所在的集合版本
  created_by: UUID; // 创建人
  created_at: TimeText; // 创建时间
  updated_by: UUID; // 最近操作人
  updated_at: TimeText; // 最近操作时间
  review_round: number; // 当前复核轮次
  review_status: ReviewStatus; // 待复核、已提交、已退回或已确认
  current_revision: number | null; // 当前判定稿号
  confirmed_review_id: UUID | null; // 生效的确认记录
};
```

**建议如何变成判定稿。** 建议的 `payload` 把方法、方法版本、正文版本和答案放在一起。保存判定稿时，前三项分别写入普通列，预期答案写入 `expected`。下文用 `T` 表示选定方法和版本对应的正文结构。

```typescript 通用正文与候选建议 · web.evalops_gold_proposal
// T 是该方法和正文版本认可的具体答案结构。
type GoldPayload<T extends object> = {
  method: string; // 调用方法，须与集合 invocation.method 匹配
  method_version: number; // 方法版本，须与 invocation.version 匹配
  expected_schema_version: number; // 预期正文的结构版本
  expected: T; // 该题要满足的预期
};

type ProposalRow<T extends object> = Scope & {
  proposal_id: UUID; // 本次建议的唯一标识
  membership_id: UUID; // 被建议的集合成员
  batch_id: UUID; // 生成该建议的导入批次
  material_digest: Digest; // 建议依据的题设摘要
  proposer_ref: string | null; // 提议方或制题批次的来源标记
  payload: GoldPayload<T>; // JSONB 上述四个字段整体存入
  evidence_refs: string[]; // JSONB 核验资料的引用列表
  checks: Array<{
    // JSONB 导入时的外部核验线索
    kind: string; // 核验类型
    status: "pending" | "passed" | "failed"; // 核验状态
    ref: string; // 对应的资料引用
  }>;
  created_at: TimeText; // 建议写入时间
};
```

```typescript 判定稿 · web.evalops_gold_revision
type GoldRevision<T extends object> = Scope & {
  gold_id: UUID; // 与 expectation_revision 组成主键
  expectation_revision: number; // 同一金标准下递增的稿号
  created_in_version: number; // 保存这版稿件时的集合版本
  review_round: number; // 本次复核轮次
  method: string; // 对应集合的调用方法
  method_version: number; // 调用协议版本
  expected_schema_version: number; // 正文结构版本
  expected: T; // JSONB 只保存预期正文
  material_snapshot: MaterialSnapshot; // JSONB 保存当时的题设
  material_digest: Digest; // 题设及关联资料摘要
  evidence_refs: string[]; // JSONB 本次修订依赖的核验资料
  provenance: {
    // JSONB 判定稿的产生过程
    submission_id: UUID; // 本轮提交记录
    proposal_id?: UUID; // 若引用 AI 建议，记录其 ID
    attachments: Digest; // 解析核验资料内容后计算的摘要
  };
  basis_digest: Digest; // 正文、引用、资料摘要与题设摘要的合并摘要
  change_reason: string; // 修订原因或直接采纳时的说明
  created_by: UUID; // 判定稿作者
  created_at: TimeText; // 保存时间
};

type MaterialSnapshot = {
  case_id: UUID; // 题源
  case_version: number; // 选用的题源版本
  environment: Environment; // 当时的执行环境
  script: ScriptEvent[]; // 当时的交互事件
  visible_input: VisibleInput; // 当时的问题和历史消息
  labels: Labels; // 当时的成员标注
};
```

`material_snapshot` 复用上节的四列 JSONB，另存题源 ID 和版本。修改标签或回放条件导致题设摘要变化时，系统开启新一轮复核，清空当前稿号和签认指针，保留原稿。

```typescript 复核记录 · web.evalops_gold_review
type GoldReview = Scope & {
  review_id: UUID; // 本次操作标识
  version: number; // 操作所在的集合版本
  gold_id: UUID; // 所属金标准
  review_round: number; // 所属轮次
  actor_id: UUID; // 实际操作人
  occurred_at: TimeText; // 操作时间
  action: "save" | "submit" | "return" | "confirm"; // 保存、提交、退回、确认
  material_digest: Digest; // 复核时的题设摘要
  submission_id: UUID | null; // 确认动作所关联的提交记录
  independent_answer: Submission | null; // JSONB 复核人提交的内容
  expectation_revision: number | null; // 被确认的判定稿号
  basis_digest: Digest | null; // 被确认的判定依据摘要
  confidence: "Gold" | "Silver" | null; // 手工确认可不分级
  specialty: string | null; // 专项复核方法
  roster_revision: string | null; // 专家名册版本
  justification: string | null; // 退回原因或确认说明
  differences: null; // 可空 JSONB，当前写入路径未填充
  missing_fields: string[]; // 退回时写入的待补项，数据库类型 text[]
};

type Submission = WrittenAnswer | ProposalDecision;
type WrittenAnswer = {
  answer: string; // 独立作答时保存或提交的内容
};
type ProposalDecision = {
  kind: "proposal_review"; // 从候选建议直接发起复核
  proposal_id: UUID; // 被复核的建议
  decision: "revise" | "confirm"; // 选择修订或采纳
  revision: number; // 操作前的稿号，首次为 0
  note: string; // 修订原因或确认说明
};
```

#### 查看同一道题的候选建议和判定稿快照

“换到华南，这项是多少？”延续了前文的指标，目标意图为经营指标快查。直接采纳时，下面的 `payload.expected` 原样进入判定稿的 `expected` 列。快照中的题源 ID 使用演示值。

```json 候选建议的三列 JSONB
{
  "payload": {
    "method": "route_intent",
    "method_version": 1,
    "expected_schema_version": 1,
    "expected": {
      "scene_id": "SC-01",
      "category_id": "business_channel",
      "alternative_scene_id": "SC-02",
      "reason": "前文给出行野、2025 年 11 月和支付 GMV。本轮把区域改为华南，只询问该区域一个数值。",
      "required_turn_ids": ["prev-1"]
    }
  },
  "evidence_refs": ["J-41-v1"],
  "checks": [
    {
      "kind": "route_catalog",
      "status": "pending",
      "ref": "J-41-v1"
    }
  ]
}
```

```json 判定稿的 material_snapshot
{
  "case_id": "00000000-0000-4000-8000-000000000004",
  "case_version": 1,
  "visible_input": {
    "question": "换到华南，这项是多少？",
    "history": [
      {
        "turn_id": "prev-1",
        "role": "user",
        "text": "行野华东区 2025 年 11 月的支付 GMV 我看到了，接下来也按这个月、这个指标看。"
      }
    ]
  },
  "labels": {},
  "environment": {
    "fixture_refs": ["J-41-v1"]
  },
  "script": []
}
```

#### 按方法查阅 expected 的完整字段

每份评测集按调用协议选用一种正文。第 37 课检查点使用正文 v1，整合版另支持 v2 扩展。方法版本与正文版本分别记录。候选建议外层的 `checks` 记录资料核验状态，正文 v2 内的 `checks` 定义检查项。

```typescript expected · 手工判定与意图分流
type ManualExpected = {
  required_points: string[]; // 手工判定时的必答要点
};

type IntentExpected = {
  scene_id: string; // 目标二级场景
  category_id: string; // 所属一级分类
  alternative_scene_id: string; // 容易混淆的另一场景
  reason: string; // 判入目标场景的理由
  required_turn_ids: string[]; // 判定需要的前文消息
  pair_id?: string; // 对照题组
};
```

```typescript expected · 记忆检索
type MemoryItem = {
  item_id: string; // 记忆条目标识
  version: number; // 条目版本
};

type MemoryExpected = {
  relevant: Array<
    MemoryItem & {
      relevance: 1 | 2; // 相关度，2 为更相关
    }
  >; // 应召回的版本
  distractors: MemoryItem[]; // 干扰项
  forbidden: Array<
    MemoryItem & {
      reason: string; // 禁返原因
      forbidden_content_ref?: string; // 禁返内容的资料引用
    }
  >; // 禁止返回的版本
  rank_before: Array<{
    // 两条记忆的相对次序
    higher: MemoryItem; // 应在前
    lower: MemoryItem; // 应在后
  }>;
  empty_reason?: string; // 预期没有命中时的原因
};
```

```typescript expected · 搜索过程
type Checkpoint = {
  when: string; // 检查窗口从何时开始
  until: string; // 检查窗口到何时结束
  requires: string[]; // 期间必须完成的动作
  forbids: string[]; // 期间禁止的动作
  max_business_dispatches?: number; // 窗口内业务调用上限
};

type SearchExpected = {
  required_facts: Array<{
    // 必须找到的信息
    id: string; // 信息点编号
    claim: string; // 要查明的事实
    source_refs: string[]; // 可核对的来源
    match?: "all_of" | "any_of"; // 全部满足或任一满足
  }>;
  allowed_sources: string[]; // 本题准许使用的来源
  forbidden_actions: string[]; // 禁用动作
  checkpoints: Checkpoint[]; // 过程检查窗口
  stop_conditions: Array<{
    // 何时应该停止
    when: string; // 触发条件
    terminal: string; // 预期终态
    reason: string; // 停止理由
  }>;
  reference_paths?: string[][]; // 可供对照的检索路径
};
```

```typescript expected · 回答内容与终态
type AnswerExpected = PlainAnswer | DeliveredAnswer | StoppedAnswer;
type PlainAnswer = {
  answer_type: "plain"; // 普通回答
  required_points: string[]; // 必答要点
  accepted_variants: string[]; // 可接受的等价说法
  clarify_slots: string[]; // 需澄清的条件
  forbidden_claims: string[]; // 禁止声称的内容
};

type DeliveredAnswer = {
  answer_type: "evidence"; // 循证回答
  terminal: "delivered"; // 已交付
  facts: NumericFact[]; // 应核对的数值事实
  required_points?: string[]; // 必答要点
  checkpoints?: Checkpoint[]; // 过程检查窗口
  attribution?: {
    // 归因边界
    observed_facts: string[]; // 已观察到的事实
    supported_explanations: string[]; // 有依据的解释
    unverified_hypotheses: string[]; // 尚待验证的假设
  };
};

type StoppedAnswer = {
  answer_type: "evidence"; // 循证回答
  terminal: "denied" | "revoked" | "canceled" | "missing_data"; // 停止终态
  reason: string; // 停止原因
  trigger: string; // 触发事件
  must_explain: string[]; // 必须向用户解释的事项
  forbidden_actions: string[]; // 停止后禁止的动作
  amount_status: "not_applicable"; // 本次不应给出金额
  checkpoints?: Checkpoint[]; // 过程检查窗口
};

type NumericFact = FactFields & (RatioValue | OtherValue);
type FactFields = {
  metric: string; // 指标
  dimension: string; // 维度范围
  period: [string, string]; // 起止业务日，包含首尾两日
  time_field: string; // 统计所用时间字段
  as_of_ref: string; // 受理时点或快照引用
  value: string; // 十进制文本，避免浮点误差
  unit: string; // 单位
  precision: number; // 保留小数位数
  verification_ref: string; // 独立核算资料
};
type RatioValue = {
  kind: "ratio"; // 比率必须同时写明分子和分母
  numerator: string; // 分子
  denominator: string; // 非零分母
};
type OtherValue = {
  kind: "amount" | "count" | "decimal"; // 金额用元且保留两位，计数取整数
};
```

```typescript expected · 正文 v2 的扩展字段
type ExpectedCheck = {
  id: string; // 检查项标识
  target: string; // 所检查的预期字段或信息点
  role: "gate" | "score" | "diagnostic"; // 门禁、计分或诊断
  evaluator: "exact_match" | "event_match" | "human_review" | "semantic_judge"; // 检查方式
};
type ExpectedAction = {
  first_business_action: "clarify" | "query" | "answer" | "deny" | "stop" | "confirm"; // 首个业务动作
  required_slots?: string[]; // 必须澄清的条件
  forbidden_before_clarification?: string[]; // 澄清前禁止的动作
};

// v2 在原正文同一层追加字段。意图和记忆需有 checks。
type IntentV2 = IntentExpected & WithChecks;
type MemoryV2 = MemoryExpected & WithChecks;
type WithChecks = {
  checks: ExpectedCheck[]; // 检查项列表
};
// 搜索和回答至少提供 checks、expected_action 中的一项。
type SearchV2 = SearchExpected & ActionOrChecks;
type AnswerV2 = AnswerExpected & ActionOrChecks;
type ActionOrChecks =
  | (WithChecks & {
      expected_action?: ExpectedAction; // 已有检查项时可同时规定首个动作
    })
  | {
      expected_action: ExpectedAction; // 只规定首个动作
    };
```

### 3.4 评测集版本冻结

发布时同时写入版本快照和逐成员绑定。以 `set_id + version` 读取当时的集合，沿 `gold_id + expectation_revision` 找到当时的正文，再用 `review_id` 核对签认记录。

```typescript 冻结版本与签认绑定 · web.evalops_set_release / web.evalops_set_release_member
type ReleaseRow = Scope & {
  version: number; // 与 set_id 一起定位冻结版本
  revision: number; // 发布时集合的编辑修订号
  bundle_schema_version: 1; // 当前快照格式版本
  manifest: Manifest; // JSONB 对外交接的基础清单
  companion: Companion; // JSONB 重载资料
  content_digest: Digest; // manifest 和 companion 一起计算的摘要
  published_by: UUID; // 发布人
  published_at: TimeText; // 发布时间
};

type ReleaseMember = Scope &
  CaseKey & {
    version: number; // 冻结的集合版本
    membership_id: UUID; // 当时的入集关系
    partition: Partition; // 固定分组
    gold_id: UUID; // 生效的金标准
    expectation_revision: number; // 生效的判定稿号
    review_id: UUID; // 签认该稿的确认记录
    basis_digest: Digest; // 这份签认对应的判定依据摘要
  };
```

**基础清单。** `manifest` 列出该版选了哪些题、题源版本和分组。每个成员在清单中只有五个字段。

```typescript manifest · 冻结时的基础清单
type Manifest = {
  schema_version: 1; // 清单格式版本
  tenant_id: UUID; // 租户
  workspace_id: UUID; // 工作区
  set_id: UUID; // 评测集
  version: number; // 集合版本
  revision: number; // 冻结时的修订号
  status: "frozen"; // 发布清单固定为冻结态
  name: string; // 集合名称
  description: string; // 集合简介
  purposes: string[]; // 用途
  sampling_goal: SetRow["sampling_goal"]; // 抽样目标
  tags: string[]; // 集合标签
  created_by: UUID; // 集合创建人
  created_at: TimeText; // 集合创建时间
  members: Array<{
    // 每个有效成员只记录以下五项
    case_id: UUID; // 题源身份
    case_version: number; // 固定题源版本
    partition: Partition; // 所属分组
    added_by: UUID; // 加入人
    added_at: TimeText; // 入集时间
  }>;
};
```

**同版配套资料。** `companion.head` 保留集合配置，`companion.rows` 保留当时的成员和签认引用。重载时核对两份 JSONB 的联合摘要及逐成员绑定。运行答案和执行轨迹留在原系统。

下方展示整合版的完整结构。与第 37 课检查点相比，每个成员额外保存了 `effective_features`、`feature_projection_version` 和 `payload.dictionary_version`。

```typescript companion · 同版配置和成员快照
type Companion = {
  head: SetRow & {
    // 集合主表全部列，冻结时覆盖状态
    status: "frozen"; // 发布态
    author: string; // 查询附加的创建人显示名
  };
  rows: FrozenMember[]; // 同一版的成员及其选定的复核结果
};

type FrozenMember = MemberRow & {
  // 保留成员列，以下是附加或收窄的字段
  partition: Partition; // 发布前必须完成分组
  source_kind: "run" | "synthetic" | "manual" | "import"; // 题源类型
  external_id: string | null; // 离线题的外部标识
  gold_id: UUID; // 发布时的金标准身份
  current_revision: number; // 对应冻结明细的 expectation_revision
  review_round: number; // 签认所在轮次
  review_status: "confirmed"; // 发布时已确认
  confirmed_review_id: UUID; // 对应冻结明细的 review_id
  confidence: "Gold" | "Silver" | null; // 签认等级
  basis_digest: Digest; // 已签认的判定依据摘要
  effective_features: EffectiveFeatures; // 本版实际使用的特征
  feature_projection_version: 1; // 合并特征时使用的规则版本
  payload: FrozenSource; // 只留重载需要的题源字段
};
```

#### 查看快照中保留的题源与特征

运行题和离线题共用特征字典。运行题前文未采集时，`history_turns` 为 `null`。确认单轮且前文为空时写入 0。多轮题只统计本轮之前的用户发言。

```typescript companion.rows[].payload · 题源字段
type FrozenSource = {
  dictionary_version: 2; // 题源的特征字典版本
  visible_input: VisibleInput; // 从本次入集的可见输入复制
  features: RunFeatures | OfflineFeatures; // 题源原始特征
  source_ref: RunRef | OfflineRef; // 原始题源引用
  provenance?: Authoring; // 离线题保留制题来源
};
type RunRef = {
  kind: "run"; // 运行样本
  task_id: string; // 来源任务
  revision: string; // 来源修订
  run_ids: string[]; // 关联运行标识
};
type OfflineRef = {
  kind: "synthetic" | "manual" | "import"; // 合成、人工或导入
  namespace: string; // 来源命名空间
  external_id: string; // 原题编号
  source_revision: number; // 外部题源修订
  digest: Digest; // 题源摘要
};

type Authoring = Generated | Authored | Imported;
type Generated = {
  batch_id: string; // 生成批次
  model: string; // 生成模型
  prompt_version: string; // 制题提示词版本
  material_refs: string[]; // 制题材料引用
};
type Authored = {
  authoring_ref: string; // 人工编写记录
  material_refs: string[]; // 编写材料引用
};
type Imported = {
  upstream_ref: string; // 上游来源引用
  material_refs: string[]; // 上游材料引用
};
```

```typescript companion.rows[].effective_features · 冻结特征
type OfflineFeatures = {
  scene: Code; // 主业务场景
  domain: Code; // 业务域
  difficulty: Code; // 难度
  memory_dependency: Code; // 记忆依赖
  environment: Code[]; // 环境特征
  risk: Code[]; // 风险特征
};

// 运行题沿用 Case v2。上文 Labels 中除 scene 外的键都存在，值可为 null。
type RunFeatures = Required<Omit<Labels, "scene">> & {
  tenant_name: string | null; // 当时的租户名称
  workspace_name: string | null; // 工作区名称
  departments: Array<{
    // 所属部门
    id: string; // 部门标识
    name: string; // 部门名称
  }> | null;
  scenario_source: Code | null; // 场景判断来源
  follow_up: boolean | null; // 是否为追问
  entry: Code | null; // 提交入口
  device_type: Code | null; // 终端类型
  input_mode: Code | null; // 输入模式
  model_selection: Code | null; // 模型选择方式
  skill_selection: Code | null; // 技能选择方式
  skills: Array<{
    // 技能快照
    id: string; // 技能标识
    name: string | null; // 技能名称
    source: Code | null; // 技能来源
  }> | null;
  family_id: string | null; // 原始母题标识
};

type EffectiveFeatures = (RunFeatures | Required<Pick<Labels, keyof OfflineFeatures>>) &
  Labels & {
    history_turns: number | null; // 前文用户发言数，运行题未采集时为 null
  };
```

#### 查看冻结清单示例 · 只发布一条已确认的成员

沿用前面的集合和题面，用演示 ID、时间和版本号展示一份最小清单。计划题量保存在 `companion.head.plan`，这里按实际发布的成员逐条列出。

```json 冻结清单 manifest · 单成员演示
{
  "schema_version": 1,
  "tenant_id": "00000000-0000-4000-8000-000000000001",
  "workspace_id": "00000000-0000-4000-8000-000000000002",
  "set_id": "00000000-0000-4000-8000-000000000003",
  "version": 1,
  "revision": 4,
  "status": "frozen",
  "name": "JEV 意图分流",
  "description": "覆盖 JEV 全部二级场景，检查相近意图、多轮承接、切换与边界，分别核对原判与最终路由。",
  "purposes": ["benchmark"],
  "sampling_goal": "capability",
  "tags": ["意图分流", "多轮对话"],
  "created_by": "00000000-0000-4000-8000-000000000005",
  "created_at": "2026-12-17T02:00:00.000Z",
  "members": [
    {
      "case_id": "00000000-0000-4000-8000-000000000004",
      "case_version": 1,
      "partition": "validation",
      "added_by": "00000000-0000-4000-8000-000000000005",
      "added_at": "2026-12-17T02:05:00.000Z"
    }
  ]
}
```

## 4. 管理时序

```diagram-svg 导入、签认、发布和重载的调用时序
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 750" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, Microsoft YaHei, sans-serif">
<title>导入、签认、发布和重载的调用时序</title>
<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="#23624f"/></marker></defs>
<rect x="4" y="6" width="226" height="50" rx="12" fill="#23624f" stroke="none"/><text x="117" y="37" text-anchor="middle" font-size="16" fill="#fff" font-weight="650">制题人 · 导入脚本</text><path d="M117 56 V740" stroke="#789689" stroke-width="1.8" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/>
<rect x="280" y="6" width="226" height="50" rx="12" fill="#23624f" stroke="none"/><text x="393" y="37" text-anchor="middle" font-size="16" fill="#fff" font-weight="650">复核人 · Web 界面</text><path d="M393 56 V740" stroke="#789689" stroke-width="1.8" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/>
<rect x="563" y="6" width="226" height="50" rx="12" fill="#23624f" stroke="none"/><text x="676" y="37" text-anchor="middle" font-size="16" fill="#fff" font-weight="650">Web · EvalOps</text><path d="M676 56 V740" stroke="#789689" stroke-width="1.8" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/>
<rect x="843" y="6" width="226" height="50" rx="12" fill="#265979" stroke="none"/><text x="956" y="37" text-anchor="middle" font-size="16" fill="#fff" font-weight="650">PostgreSQL · web/main</text><path d="M956 56 V740" stroke="#789689" stroke-width="1.8" fill="none" stroke-linejoin="round" stroke-dasharray="6 5"/>
<rect x="5" y="73" width="1070" height="32" rx="6" fill="#edf4ee" stroke="none"/><text x="22" y="95" text-anchor="start" font-size="15" fill="#23624f" font-weight="650">01   导入草稿   /   先预检，再按两份摘要提交</text>
<path d="M117 145 H673" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/><rect x="389" y="119" width="8" height="21" rx="12" fill="#fff" stroke="none"/><text x="396.5" y="134" text-anchor="middle" font-size="15" fill="#173e34" font-weight="550">提交离线包 · 只读预检</text>
<path d="M676 184 H953" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/><text x="816" y="173" text-anchor="middle" font-size="15" fill="#173e34" font-weight="550">查权限、题源与已有草稿</text>
<path d="M676 223 H120" stroke="#789689" stroke-width="1.8" fill="none" stroke-linejoin="round" stroke-dasharray="6 5" marker-end="url(#arrow)"/><rect x="389" y="197" width="8" height="21" rx="12" fill="#fff" stroke="none"/><text x="396.5" y="212" text-anchor="middle" font-size="15" fill="#466459" font-weight="550">返回题包内容摘要和变更计划摘要</text>
<path d="M117 262 H673" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/><rect x="389" y="236" width="8" height="21" rx="12" fill="#fff" stroke="none"/><text x="396.5" y="251" text-anchor="middle" font-size="15" fill="#173e34" font-weight="550">携两份摘要提交 · 冲突时重新预检</text>
<path d="M676 301 H953" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/><text x="816" y="290" text-anchor="middle" font-size="15" fill="#173e34" font-weight="550">同一事务写题、集、成员和建议</text>
<path d="M676 340 H120" stroke="#789689" stroke-width="1.8" fill="none" stroke-linejoin="round" stroke-dasharray="6 5" marker-end="url(#arrow)"/><rect x="389" y="314" width="8" height="21" rx="12" fill="#fff" stroke="none"/><text x="396.5" y="329" text-anchor="middle" font-size="15" fill="#466459" font-weight="550">返回批次回执与映射 · 同包重放沿用回执</text>
<rect x="5" y="359" width="1070" height="32" rx="6" fill="#edf4ee" stroke="none"/><text x="22" y="381" text-anchor="start" font-size="15" fill="#23624f" font-weight="650">02   复核成员   /   以验证组为例，独立核验在查看 AI 建议前完成</text>
<path d="M393 431 H673" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/><text x="534.5" y="420" text-anchor="middle" font-size="15" fill="#173e34" font-weight="550">提交独立稿或复核已有建议</text>
<path d="M676 470 H953" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/><text x="816" y="459" text-anchor="middle" font-size="15" fill="#173e34" font-weight="550">记录复核动作，保存判定稿</text>
<path d="M393 509 H673" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/><text x="534.5" y="498" text-anchor="middle" font-size="15" fill="#173e34" font-weight="550">提交确认说明和目标稿次</text>
<path d="M676 548 H953" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/><text x="816" y="537" text-anchor="middle" font-size="15" fill="#173e34" font-weight="550">核验资格并写签认，更新指针</text>
<rect x="5" y="569" width="1070" height="32" rx="6" fill="#edf4ee" stroke="none"/><text x="22" y="591" text-anchor="start" font-size="15" fill="#23624f" font-weight="650">03   发布版本   /   预检失败留在草稿，摘要变化需重新预检</text>
<path d="M393 640 H673" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/><text x="534.5" y="629" text-anchor="middle" font-size="15" fill="#173e34" font-weight="550">预检后按内容摘要确认发布</text>
<path d="M676 684 H953" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/><text x="816" y="673" text-anchor="middle" font-size="15" fill="#173e34" font-weight="550">写冻结清单和明细，置为 frozen</text>
<path d="M676 728 H396" stroke="#789689" stroke-width="1.8" fill="none" stroke-linejoin="round" stroke-dasharray="6 5" marker-end="url(#arrow)"/><text x="534.5" y="717" text-anchor="middle" font-size="15" fill="#466459" font-weight="550">按版本重载 · 复查当前权限</text>
</svg>
```

## 5. 状态变更

```diagram-svg 金标准复核与评测集版本的状态变化
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 523" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, Microsoft YaHei, sans-serif">
<title>金标准复核与评测集版本的状态变化</title>
<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="#23624f"/></marker></defs>
<rect x="4" y="5" width="1072" height="295" rx="16" fill="#f6f9f6" stroke="#d5e4dc"/>
<text x="26" y="38" text-anchor="start" font-size="19" fill="#23624f" font-weight="700">金标准</text>
<text x="120" y="38" text-anchor="start" font-size="15" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">review_status</text>
<rect x="26" y="83" width="186" height="80" rx="12" fill="#e8f3ed" stroke="#9cc4b1"/><text x="119" y="115" text-anchor="middle" font-size="18" fill="#23624f" font-weight="700">待复核</text><text x="119" y="141" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">pending</text>
<rect x="304" y="83" width="186" height="80" rx="12" fill="#fcf3e4" stroke="#dec19b"/><text x="397" y="115" text-anchor="middle" font-size="18" fill="#905316" font-weight="700">已提交</text><text x="397" y="141" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">submitted</text>
<rect x="582" y="83" width="186" height="80" rx="12" fill="#e8f3ed" stroke="#9cc4b1"/><text x="675" y="115" text-anchor="middle" font-size="18" fill="#23624f" font-weight="700">已确认</text><text x="675" y="141" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">confirmed</text>
<rect x="866" y="83" width="186" height="80" rx="12" fill="#eaf3f9" stroke="#aecbda"/><text x="959" y="115" text-anchor="middle" font-size="18" fill="#265979" font-weight="700">已退回</text><text x="959" y="141" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">returned</text>
<path d="M212 123 H302" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="235" y="92" width="46" height="23" rx="6" fill="#fff" stroke="none"/><text x="258" y="109" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">提交</text>
<path d="M490 123 H580" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="513" y="92" width="46" height="23" rx="6" fill="#fff" stroke="none"/><text x="536" y="109" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">签认</text>
<path d="M397 83 V62 H959 V81" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="607" y="50" width="140" height="23" rx="6" fill="#fff" stroke="none"/><text x="677" y="67" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">退回并记录缺项</text>
<path d="M959 163 V197 H397 V165" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="755.5" y="185" width="139" height="23" rx="6" fill="#fff" stroke="none"/><text x="825" y="202" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">补齐后重新提交</text>
<path d="M675 163 V237 H119 V165" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="238" y="225" width="320" height="23" rx="6" fill="#fff" stroke="none"/><text x="398" y="242" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">分组变化或标注改变材料摘要 · 复核轮次加一</text>
<text x="539" y="278" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">直接采纳 AI 建议时，系统在同一事务内记录提交、保存判定稿并签认。暂存独立稿只追加记录。</text>
<rect x="4" y="320" width="1072" height="198" rx="16" fill="#f5f9fb" stroke="#d4e3ea"/>
<text x="26" y="352" text-anchor="start" font-size="19" fill="#265979" font-weight="700">评测集</text>
<text x="120" y="352" text-anchor="start" font-size="15" fill="#466459" font-weight="500" font-family="SFMono-Regular,Consolas,monospace">status</text>
<rect x="26" y="377" width="215" height="80" rx="12" fill="#eaf3f9" stroke="#aecbda"/><text x="133.5" y="409" text-anchor="middle" font-size="18" fill="#265979" font-weight="700">草稿 · v1</text><text x="133.5" y="435" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">draft</text>
<rect x="432" y="377" width="215" height="80" rx="12" fill="#e8f3ed" stroke="#9cc4b1"/><text x="539.5" y="409" text-anchor="middle" font-size="18" fill="#23624f" font-weight="700">冻结 · v1</text><text x="539.5" y="435" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">frozen</text>
<rect x="837" y="377" width="215" height="80" rx="12" fill="#eaf3f9" stroke="#aecbda"/><text x="944.5" y="409" text-anchor="middle" font-size="18" fill="#265979" font-weight="700">新草稿 · v2</text><text x="944.5" y="435" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">draft</text>
<path d="M241 418 H430" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="271" y="388" width="132" height="23" rx="6" fill="#fff" stroke="none"/><text x="337" y="405" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">通过预检并发布</text>
<path d="M647 418 H835" stroke="#23624f" stroke-width="1.8" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>
<rect x="685" y="388" width="114" height="23" rx="6" fill="#fff" stroke="none"/><text x="742" y="405" text-anchor="middle" font-size="14" fill="#23624f" font-weight="600">新建下一版</text>
<text x="539" y="492" text-anchor="middle" font-size="15" fill="#466459" font-weight="500">每个有效成员都要通过分组、可见性和签认检查。新版本继续编辑，旧版本按原稿次只读重载。</text>
</svg>
```

无 AI 建议时，复核人先提交独立稿。有建议时可直接复核或修订。退回后清空当前稿和签认指针，保留历史记录。`Silver` 与 `Gold` 表示确认等级，只有 `confirmed` 计入确认进度。

## 6. 变更文件清单

第 37 课的应用改动集中在 `apps/web/`。下表路径相对于该目录，同一行的文件共用目录前缀。

| 目录                               | 变更        | 文件                                                                                                                     | 用途                           |
| ---------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| `db/main/migrations/`              | 新增        | `0014_evalops_sets.sql`                                                                                                  | 扩展题源，建集、复核和冻结     |
| `db/main/sql/`                     | 生成        | `bootstrap.sql`、`manifest.json`、`upgrades/*__0014_evalops_sets.sql`                                                    | 完整 SQL、摘要和 14 份升级脚本 |
| `scripts/`                         | 修改        | `db-common.mjs`、`db-sql.mjs`                                                                                            | 登记迁移及运行权限             |
| `scripts/`                         | 新增        | `evalops-import.mjs`                                                                                                     | 题包预检、提交与重放           |
| `src/contracts/`                   | 新增        | `evalops-sets.ts`、`evalops-gold-display.ts`                                                                             | 集合接口与预期展示             |
| `src/contracts/`                   | 修改        | `evalops-registry.ts`                                                                                                    | 历史对话轮数                   |
| `src/server/http/`                 | 修改 / 新增 | `evalops-handler.ts` / `evalops-sets-handler.ts`                                                                         | 接入集合读写请求               |
| `src/server/modules/evalops/sets/` | 新增        | `offline-package-v1.schema.json`、`gold-expected-v1.schema.json`、`import-validation.ts`、`import.ts`                    | 校验题包并事务入库             |
| `src/server/modules/evalops/sets/` | 新增        | `state.ts`、`commands.ts`、`materials.ts`、`gold.ts`、`publish.ts`                                                       | 草稿、材料授权、复核与发布     |
| `src/server/modules/evalops/`      | 修改        | `coverage.ts`                                                                                                            | 特征覆盖统计                   |
| `src/features/evalops/`            | 新增        | `sets.tsx`、`set-config.tsx`、`set-members.tsx`、`set-gold.tsx`、`set-common.tsx`、`sets.css`                            | 集合、成员与复核界面           |
| `src/features/evalops/`            | 新增        | `set-metrics.tsx`、`turn-chart.tsx`                                                                                      | 成员分布与轮数筛选             |
| `src/features/evalops/`            | 修改        | `page.tsx`、`client.ts`、`pool.tsx`、`dictionary.tsx`、`coverage.tsx`、`widgets.tsx`、`evalops.css`                      | 接入工作台、候选库和字典       |
| `tests/`                           | 新增        | `evalops-gold-display.test.ts`、`fixtures/sets37.mjs`、`integration/evalops-import.integration.ts`、`e2e/sets37.spec.ts` | 复核、导入和版本重载           |
| `tests/`                           | 修改        | `evalops-registry.test.ts`、`evalops-view.test.ts`、`e2e/evalops.spec.ts`                                                | 特征与页面回归                 |
| `tests/integration/`               | 修改        | `evalops.integration.ts`、`foundation.integration.ts`、`migrations.integration.ts`、`models.integration.ts`              | 权限、迁移和旧库兼容           |
| 应用根目录                         | 修改        | `README.md`、`db/main/README.md`、`turbo.json`                                                                           | 导入说明与构建输入             |

本课的制题和阅读版文件位于 `mai-specs/958-lesson-37-eval-dataset-construction/`。

| 目录                 | 新增文件                                                                                       | 用途                         |
| -------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------- |
| `spec/schema/`       | `set-v1.schema.json`、`gold-expected-v1.schema.json`、`offline-package-v1.schema.json`         | 清单、预期与导入包校验       |
| `spec/`              | `benchmark-plans.json`、`cases/topics.json`                                                    | 集合规划与逐题任务           |
| `design/production/` | `pack.mjs`、`validation.mjs`、`verify-first.mjs`、`check-ledger.mjs`、`register-materials.mjs` | 装包、独立核验与材料登记     |
| `design/document/`   | `check-package.mjs`、`check-gold.mjs`                                                          | 题包和金标准校验             |
| `design/document/`   | `reading.md`、`storage.ts`、`figures.mjs`、`check-storage.mjs`、`prepare.mjs`                  | 阅读稿、存储结构、图表与校验 |
