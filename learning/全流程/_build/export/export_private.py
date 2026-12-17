"""Open every private context message of a Run regardless of purpose (read-only)."""
import json, os, re, sys
from collections import Counter
from uuid import UUID
import psycopg
for _l in open('/Users/virgil/02_code/02_jk/01_data_eng/02_project/02_compass/.env', encoding='utf-8'):
    _m = re.match(r'^([A-Z0-9_]+)=(.*)$', _l.strip())
    if _m and _m.group(1) in ('AGENT_MIGRATION_DATABASE_URL', 'COMPASS_RUNTIME_STATE_KEY'):
        os.environ.setdefault(_m.group(1), _m.group(2).strip().strip('"').strip("'"))
from compass_agent.runtime.private_state import SecretStore
run = UUID(sys.argv[1])
ss = SecretStore(os.environ['COMPASS_RUNTIME_STATE_KEY'])
url = os.environ['AGENT_MIGRATION_DATABASE_URL'].replace('postgresql+psycopg://', 'postgresql://')
out = []
with psycopg.connect(url) as c:
    for mid, o, role, step, att, priv, refs in c.execute("select id, ordinal, role, step_id, attempt_id, private_content, source_refs from agent_message where run_id=%s and private_content is not null order by ordinal", (run,)):
        v = ss.open(bytes(priv).decode(), 'runtime-state')
        assert v['runId'] == str(run)
        out.append(dict(id=str(mid), ordinal=o, role=role, step=str(step) if step else None, attempt=str(att) if att else None, kind=v['kind'], source_refs=refs, data=v['data']))
json.dump(out, open(sys.argv[2], 'w', encoding='utf-8'), ensure_ascii=False, indent=1, default=str)
print(len(out), Counter(x['kind'].split(':')[0][:40] for x in out).most_common(20))
