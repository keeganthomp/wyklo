"""Fetch the same Solana OHLCV data used by the chart for cold launches."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json, time, subprocess, pathlib
root=pathlib.Path(__file__).resolve().parents[1] / 'public'
assets=json.loads(subprocess.check_output(['node','--input-type=module','-e',"import {assets} from './src/assets.js';console.log(JSON.stringify(assets))"],cwd=root.parent))
now=datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z')
def grab(task):
    symbol,interval=task
    market=assets[symbol]
    for attempt in range(5):
        try:
            url=f"https://datapi.jup.ag/v2/charts/{market['mint']}?interval={interval}&to={now}&candles=400"
            data=json.loads(subprocess.check_output(['curl','-fsSL','--max-time','16',url]))['candles']
            assert len(data)>80
            bars=[[bar['time'],*[float('%.8g'%bar[k]) for k in ('open','high','low','close','volume')]] for bar in data]
            (root/'data'/f'{symbol}-{interval}.json').write_text(json.dumps(bars,separators=(',',':')))
            time.sleep(.7)
            return
        except Exception as e:
            time.sleep(2**attempt)
    raise ValueError(task)
with ThreadPoolExecutor(4) as workers:
    list(workers.map(grab,[(s,t) for t in ['15_MINUTE','1_MINUTE','5_MINUTE','1_HOUR','4_HOUR','1_DAY','1_WEEK'] for s in assets]))
