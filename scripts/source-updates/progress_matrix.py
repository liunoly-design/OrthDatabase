"""Join the dashboard views to verified local evidence and registered update programs."""

from datetime import date, datetime
import json
from pathlib import Path
from zoneinfo import ZoneInfo

from orthopedic_delta import config as orthopedic_config
from update_source import origin


HERE = Path(__file__).resolve().parent
LOCAL_PORT = 18765
LOCAL_SERVICE = f'http://127.0.0.1:{LOCAL_PORT}'


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def safe_origin(url):
    try:
        return origin(url) if url else None
    except ValueError:
        return None


def origin_allowed(source, url):
    if not url:
        return False
    allowed = source['urls'] + source.get('allowed_urls', [])
    return safe_origin(url) in {safe_origin(value) for value in allowed}


def make_action(source_id, recipe, sources, target_url=None):
    source = sources[source_id]
    kind, *options = recipe or ['source']
    args = []
    implementation = '更新程序/update_source.py'
    source_url = source['urls'][0]
    accepts_target = origin_allowed(source, target_url)
    if kind == 'native':
        registered = next(item for item in source['native'] if item['name'] == options[0])
        args = ['--native', *options]
        label = registered['note']
        implementation = registered['script']
    elif kind in ('item', 'manual') or source['mode'] != 'public':
        args = ['--url', target_url if accepts_target else source_url]
        if kind == 'manual' or not accepts_target:
            args.append('--no-follow')
            label = '保存公开页面，明细需从官方入口取得后核验。'
        else:
            label = '按这一官方出处重取公告或附件并归档。'
    else:
        label = '检查该发布方的公开栏目并保存附件。采集结果需核验后计入对应轮次。'
    return dict(source=source_id, publisher=source['label'], args=args, note=label,
                url=target_url or source_url, program=f'更新程序/sources/{source_id}.py',
                implementation=implementation)


def category_action(item, config, sources):
    item_id = item['id']
    if item.get('update_source'):
        source, *recipe = item['update_source']
        return make_action(source, recipe, sources, item.get('url'))
    if item_id in config['historical_verify']:
        return make_action('national-orthopedic', ['native', 'verify-awards'], sources, item.get('url'))
    source = 'jjj-orthopedic' if item_id.startswith('trauma-') else 'national-orthopedic'
    if item_id == 'trauma-jjj-2022':
        source = 'tianjin-procurement'
    recipe = ['item'] if origin_allowed(sources[source], item.get('url')) else []
    if item_id in {'trauma-alliance-2024', 'trauma-league-2022'}:
        source = 'chongqing-medical-insurance'
        recipe = []
    return make_action(source, recipe, sources, item.get('url'))


def iso_day(value):
    try:
        return date.fromisoformat(value).isoformat() == value
    except (TypeError, ValueError):
        return False


def execution_records(root, regions, rounds):
    verified = {}
    paths = [HERE / 'procurement_execution.json', *sorted((root / '地方执行核验').glob('*.json'))]
    archive_keys = set()
    for path in paths:
        seen = set() if path.parent == HERE else archive_keys
        for entry in read_json(path):
            area = entry['area']
            status = entry.get('status', 'effective')
            effective_on = entry.get('effective_on')
            if area not in regions or status not in {'effective', 'partial', 'announced', 'provincial'}:
                raise ValueError(f'{path.name} 的地区或执行状态无效: {area}, {status}')
            if status in {'effective', 'partial'} and not iso_day(effective_on):
                raise ValueError(f'{path.name} 的生效日期无效: {effective_on}')
            if status in {'announced', 'provincial'} and effective_on is not None:
                raise ValueError(f'{path.name} 应将已确认的生效日期登记为 effective 或 partial')
            if not safe_origin(entry['url']) or not entry.get('rounds'):
                raise ValueError(f'{path.name} 需要执行公告链接及对应轮次')
            for round_id in entry['rounds']:
                target = f'{area}:{round_id}'
                if not rounds.get(round_id) or target in seen:
                    raise ValueError(f'{path.name} 的轮次未知或重复: {target}')
                seen.add(target)
                verified[target] = dict(entry, status=status)
    return verified


def dashboard_matrix(root, rows):
    config = read_json(HERE / 'progress_matrix.json')
    orthopedics = orthopedic_config()
    sources = read_json(root / '更新程序/sources.json')
    categories = {item['id']: item for item in rows if item['group'] == 'category'
                  and item.get('procurement', {}).get('scope') != 'provincial'}
    specs = {key: categories[key].get('procurement', config.get('coverage', {}).get(key))
             for key in categories}
    execution = execution_records(root, config['regions'], specs)
    round_labels = {**config['columns'], **{key: item.get('matrix_round', item['version'])
                                          for key, item in categories.items() if key not in config['columns']}}
    columns = [dict(id=key, round=title, line=categories[key]['area'],
                    title=categories[key]['title'], version=categories[key]['version'])
               for key, title in round_labels.items()]
    products = list(dict.fromkeys(column['line'] for column in columns))
    columns.sort(key=lambda column: products.index(column['line']))
    regions = [
        dict(id='国家组织', project='国家中选与供应', scope='national'),
        dict(id='省际联盟', project='联盟中选与供应', scope='alliance'),
        *(dict(id=area, project='省级执行与价格', scope='local') for area in config['regions']),
    ]
    cells = {}
    actions = {}
    coverage = {}
    overrides = {item['matrix_cell']: item for item in rows if 'matrix_cell' in item}
    for item in rows:
        key = item['id']
        if item['group'] == 'category' and key in orthopedics:
            source = orthopedics[key]['source']
            actions[key] = make_action(source, ['native', 'collect-increment', '--target', key], sources,
                                       item.get('url') or next(iter(orthopedics[key]['notices']), None))
            actions[key]['incremental'] = True
        elif key in config['details']:
            source, *recipe = config['details'][key]
            actions[key] = make_action(source, recipe, sources, item.get('url'))
        elif item['group'] == 'category':
            actions[key] = category_action(item, config, sources)
        elif item['group'] == 'province' and item['area'] in config['regions']:
            source = config['regions'][item['area']]
            actions[key] = make_action(source, [], sources, item.get('url'))

    for region, source in config['regions'].items():
        actions[f'price:{region}'] = make_action(source, [], sources)

    for column in columns:
        key = column['id']
        category = categories[key]
        spec = specs[key]
        if spec:
            if spec.get('price_date') is not None and not iso_day(spec['price_date']):
                raise ValueError(f'{key} 的中选价公布日期无效')
            shared = dict(category, **spec.get('record', {}))
            if 'count_audit' in spec:
                path, official, collected = spec['count_audit']
                counts = read_json(root / path)
                shared.update(official=counts[official], collected=counts[collected])
                if shared['status'] == 'complete' and shared['official'] != shared['collected']:
                    shared['status'] = 'difference'
            action_id = key
            if key not in orthopedics and key in config.get('coverage_actions', {}):
                source, *recipe = config['coverage_actions'][key]
                action_id = f'coverage:{key}'
                actions[action_id] = make_action(source, recipe, sources, shared.get('url'))
            coverage[key] = dict(scope=spec['scope'], members=spec.get('members'),
                                 source=spec['source'], record=shared, action_id=action_id,
                                 price_date=spec.get('price_date'),
                                 price_confirmed=spec.get('price_confirmed',
                                                          shared['status'] == 'complete' and not spec.get('rules_only')),
                                 membership_partial=spec.get('membership_partial', False),
                                 rules_only=spec.get('rules_only', False))
        area = '省际联盟' if spec and spec['scope'] == 'alliance' else '国家组织'
        cells[f'{area}:{key}'] = dict(category, target=key)
        for region, default_source in config['regions'].items():
            target = f'{region}:{key}'
            evidence = config['cells'].get(region, {}).get(key)
            if evidence:
                status, path, note, *urls = evidence
                official_url = urls[0] if urls else None
                cells[target] = dict(status=status, evidence=path, note=note, url=official_url)
            override = overrides.get(target)
            if override:
                cells[target] = override
            url = execution.get(target, {}).get('url') or cells.get(target, {}).get('url')
            recipe = ['item'] if origin_allowed(sources[default_source], url) else []
            if not recipe and url:
                alternatives = [source for source in sources if origin_allowed(sources[source], url)]
                if alternatives:
                    default_source = alternatives[0]
                    recipe = ['item']
            actions[target] = make_action(default_source, recipe, sources, url)

    run_dir = root / '进度看板/更新记录'
    attempted = sorted({read_json(path)['target'] for path in run_dir.glob('*.json')} & actions.keys())
    return dict(columns=columns, regions=regions, cells=cells, actions=actions,
                attempted=attempted, service=LOCAL_SERVICE, coverage=coverage, execution=execution,
                coverage_evidence=config['coverage_evidence'])


def command_arguments(action, day=None):
    if day is None:
        day = datetime.now(ZoneInfo('Asia/Shanghai')).date()
    return [part.replace('@today', day.isoformat()) for part in action['args']]
