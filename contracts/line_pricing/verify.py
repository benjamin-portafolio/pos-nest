#!/usr/bin/env python3
"""S1 fixture oracle only. No production imports, database, network or writes."""
import argparse
import copy
from datetime import datetime, timezone, timedelta
import hashlib
import json
from pathlib import Path
import re

EXPECTED_SHA256 = 'c696cac9cc00f80ae11991cbfa49f48fe312c5c84442b95b3a19fa6e992e5824'
MAX = 9007199254740991
PRICE = {'price_snapshot_version', 'normal_price_minor_snapshot',
         'offer_price_minor_snapshot', 'effective_price_source',
         'price_selection', 'price_configuration_event_id'}
META = 'manual_price_metadata'
BASE = {'variant_id', 'product_name_snapshot', 'variant_name_snapshot',
        'sale_mode_snapshot', 'quantity', 'measured_quantity_atomic',
        'unit_price_minor', 'standard_cost_minor_snapshot',
        'price_reference_quantity_atomic_snapshot', 'sale_unit_code_snapshot',
        'sale_unit_symbol_snapshot', 'sale_unit_atomic_factor_snapshot'}
UUID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$', re.I)

class Invalid(ValueError):
    pass

def need(ok, code):
    if not ok:
        raise Invalid(code)

def integer(v, minimum=0):
    need(type(v) is int and minimum <= v <= MAX, 'integer_range')
    return v

def uid(v):
    need(isinstance(v, str) and UUID.fullmatch(v) is not None, 'uuid')

def text(v):
    need(isinstance(v, str) and v == v.strip() and bool(v) and len(v.encode('utf-16-le')) // 2 <= 500, 'context')

def reason(v, normalize=False):
    if v is None:
        return None
    need(isinstance(v, str), 'reason')
    n = v.strip() or None
    need(n is None or len(n.encode('utf-16-le')) // 2 <= 200, 'reason')
    need(normalize or n == v, 'reason_not_normalized')
    return n

def metadata(m):
    need(isinstance(m, dict) and set(m) == {'operation_id', 'user_id', 'device_id', 'changed_at_ms', 'reason'}, 'metadata')
    uid(m['operation_id'])
    text(m['user_id']); text(m['device_id'])
    integer(m['changed_at_ms'], 1); reason(m['reason'])

def amount(s):
    p = integer(s['unit_price_minor'], 1)
    q = integer(s['quantity'] if s['sale_mode_snapshot'] == 'unit' else s['measured_quantity_atomic'], 1)
    d = 1 if s['sale_mode_snapshot'] == 'unit' else integer(s['price_reference_quantity_atomic_snapshot'], 1)
    return integer((2 * p * q + d) // (2 * d))

def snapshot(s, mode=None):
    need(isinstance(s, dict), 'snapshot')
    need(BASE <= set(s), 'snapshot_fields')
    uid(s['variant_id'])
    need(isinstance(s['product_name_snapshot'], str) and bool(s['product_name_snapshot'].strip()), 'name')
    if s['standard_cost_minor_snapshot'] is not None:
        integer(s['standard_cost_minor_snapshot'])
    if 'consumption_configuration_key' in s:
        need(s['consumption_configuration_key'] is None or isinstance(s['consumption_configuration_key'], str), 'consumption_key')
    if s['sale_mode_snapshot'] == 'unit':
        integer(s['quantity'], 1)
        need(all(s[k] is None for k in ['measured_quantity_atomic', 'price_reference_quantity_atomic_snapshot', 'sale_unit_code_snapshot', 'sale_unit_symbol_snapshot', 'sale_unit_atomic_factor_snapshot']), 'measure')
    else:
        need(s['sale_mode_snapshot'] == 'measured' and s['quantity'] is None, 'measure')
        for k in ['measured_quantity_atomic', 'price_reference_quantity_atomic_snapshot', 'sale_unit_atomic_factor_snapshot']:
            integer(s[k], 1)
        for k in ['sale_unit_code_snapshot', 'sale_unit_symbol_snapshot']:
            need(isinstance(s[k], str) and bool(s[k].strip()), 'measure')
    total = amount(s)
    if not PRICE.intersection(s):
        need(META not in s, 'legacy_metadata')
        return total
    need(PRICE <= set(s), 'price_partial')
    v = s['price_snapshot_version']
    need(type(v) is int and v in [2, 3], 'snapshot_version')
    if v == 2:
        need(META not in s and s['price_selection'] == 'inherit', 'v2_selection')
    else:
        need(META in s and set(s) <= BASE | PRICE | {META, 'consumption_configuration_key'}, 'v3_fields')
    normal = integer(s['normal_price_minor_snapshot'], 1)
    offer = s['offer_price_minor_snapshot']
    if offer is not None:
        integer(offer, 1); need(offer <= normal, 'offer_above_normal')
    uid(s['price_configuration_event_id'])
    selection, source = s['price_selection'], s['effective_price_source']
    need(selection in ['inherit', 'normal', 'offer', 'manual'], 'selection')
    if selection == 'manual':
        need(v == 3 and source == 'manual', 'source')
        metadata(s[META])
    else:
        need(s.get(META) is None, 'unexpected_metadata')
        need(source in ['normal', 'offer'], 'source')
        if selection != 'inherit':
            need(source == selection, 'source')
        elif mode is not None:
            need(mode in ['normal', 'offer'], 'mode')
            need(source == ('offer' if mode == 'offer' and offer is not None else 'normal'), 'global_source')
        expected = offer if source == 'offer' else normal
        need(expected is not None and s['unit_price_minor'] == expected, 'effective_amount')
    return total

def sale(p):
    has = 'pricing_contract_version' in p
    need(has == ('pricing_mode' in p), 'header_partial')
    version, mode = p.get('pricing_contract_version'), p.get('pricing_mode')
    if has:
        need(type(version) is int and version in [2, 3] and mode in ['normal', 'offer'], 'header')
    need(bool(p['lines']), 'empty_sale')
    ids = [l['sale_item_id'] for l in p['lines']]
    need(len(ids) == len(set(ids)), 'duplicate_line')
    total = 0
    for l in p['lines']:
        uid(l['sale_item_id']); uid(l['product_id']); uid(l['configuration_event_id'])
        s = l['snapshot']; v = s.get('price_snapshot_version')
        need(v is None or (has and version >= v), 'line_header')
        total += snapshot(s, mode)
        need(l['configuration_event_id'] in p['dependency_event_ids'], 'consumption_dependency')
        if v is not None:
            need(s['price_configuration_event_id'] in p['dependency_event_ids'], 'price_dependency')
        # Corpus uses no-consumption lines; physical recipes remain S2/S5 tests.
        need(l['consumption_mode'] == 'none' and l['consumptions'] == [], 'corpus_consumption')
        need((s['sale_mode_snapshot'] == 'measured') == (l['sale_unit_id'] is not None), 'sale_unit')
        if l['sale_unit_id'] is not None:
            uid(l['sale_unit_id'])
    integer(total)
    need(total == p['total_minor'] and p['currency'] == 'MXN', 'sale_total')
    need(p['payment_method'] == 'cash', 'corpus_payment')
    uid(p['payment_id']); integer(p['received_minor']); integer(p['change_minor'])
    need(p['received_minor'] >= total and p['change_minor'] == p['received_minor'] - total, 'payment')
    return total

def transition(c):
    """Validate a supplied before/after vector; never execute or persist a command."""
    b, cmd = c['before'], c['command']
    for k in ['operation_id', 'sale_id', 'sale_item_id', 'expected_draft_event_id']:
        uid(cmd[k])
    text(cmd['user_id']); text(cmd['device_id']); integer(cmd['changed_at_ms'], 1)
    integer(cmd['expected_version'], 1); need(cmd['expected_version'] < MAX, 'version_overflow')
    integer(cmd['expected_total_minor'])
    action = cmd['action']
    need(action in ['set_normal', 'set_offer', 'set_manual'], 'action')
    if action == 'set_manual':
        integer(cmd['unit_price_minor'], 1); reason(cmd['reason'], normalize=True)
    else:
        need('unit_price_minor' not in cmd and 'reason' not in cmd, 'action_fields')
    if c.get('applied_operation') is not None:
        recorded = copy.deepcopy(c['applied_operation']['command'])
        intention = copy.deepcopy(cmd)
        for value in [recorded, intention]:
            if value['action'] == 'set_manual':
                value['reason'] = reason(value['reason'], normalize=True)
        need(recorded == intention, 'operation_reused')
        return c['applied_operation']['result']
    base = c['base']
    need(base['active'] and base['status'] == 'borrador' and base['line_active'] and not base['was_cleared'], 'inactive')
    need(base['sale_id'] == cmd['sale_id'] and base['sale_item_id'] == cmd['sale_item_id'], 'identity')
    need(base['user_id'] == cmd['user_id'] and base['device_id'] == cmd['device_id'], 'owner')
    need(base['version'] == cmd['expected_version'] and base['last_event_id'] == cmd['expected_draft_event_id'] and base['total_minor'] == cmd['expected_total_minor'], 'stale_base')
    need(base['snapshot'] == b and b.get('price_selection') == cmd['expected_price_selection'], 'before')
    need(base['pricing_contract_version'] in [2, 3] and b.get('price_snapshot_version') in [2, 3], 'legacy_edit')
    old = snapshot(b, base['pricing_mode'])
    sel = action[4:]
    if sel == 'offer':
        need(b['offer_price_minor_snapshot'] is not None, 'offer_missing')
    noop = (sel == 'manual' and cmd['unit_price_minor'] == b['unit_price_minor']) or (sel != 'manual' and (b['price_selection'] == sel or (b['price_selection'] == 'inherit' and b['effective_price_source'] == sel)))
    if noop:
        need(c.get('after') == b, 'noop_mutated')
        return {'status': 'no_op', 'operation_id': cmd['operation_id'], 'event_id': None, 'version': base['version'], 'total_minor': base['total_minor'], 'pricing_contract_version': base['pricing_contract_version']}
    a = c['after']; snapshot(a, base['pricing_mode'])
    expected = copy.deepcopy(b)
    expected.update(price_snapshot_version=3, price_selection=sel, effective_price_source=sel, manual_price_metadata=None)
    if sel == 'manual':
        expected['unit_price_minor'] = cmd['unit_price_minor']
        expected[META] = {k: cmd[k] for k in ['operation_id', 'user_id', 'device_id', 'changed_at_ms']}
        expected[META]['reason'] = reason(cmd['reason'], normalize=True)
    else:
        expected['unit_price_minor'] = b[f'{sel}_price_minor_snapshot']
    need(a == expected, 'after_mutated')
    total = integer(base['total_minor'] - old + amount(a))
    return {'status': 'applied', 'operation_id': cmd['operation_id'], 'event_id': cmd['operation_id'], 'version': base['version'] + 1, 'total_minor': total, 'pricing_contract_version': 3}

def local_event(e):
    uid(e['event_id']); uid(e['aggregate_id']); text(e['user_id']); text(e['device_id'])
    need(e['aggregate_type'] == 'sale_draft' and e['event_type'] == 'precio_linea_venta_borrador_cambiado', 'event_type')
    need(e['delivery_status'] == 'not_required' and all(e.get(k) is None for k in ['server_sequence', 'base_server_sequence', 'created_at_server']), 'local_only')
    integer(e['base_version'], 1); need(e['base_version'] < MAX, 'version_overflow')
    try:
        stamp = datetime.fromisoformat(e['created_at_local'].replace('Z', '+00:00'))
        need(stamp.tzinfo is not None and stamp.microsecond % 1000 == 0, 'event_time')
        millis = (stamp - datetime(1970, 1, 1, tzinfo=timezone.utc)) // timedelta(milliseconds=1)
    except (KeyError, ValueError, TypeError):
        raise Invalid('event_time')
    p = e['payload']
    need(set(p) == {'payload_version', 'action', 'sale_item_id', 'expected_draft_event_id', 'expected_price_selection', 'previous_pricing_contract_version', 'pricing_contract_version', 'pricing_mode', 'before', 'after', 'previous_total_minor', 'total_minor'}, 'event_fields')
    need(type(p['payload_version']) is int and p['payload_version'] == 1, 'payload_version')
    b = p['before']
    cmd = dict(operation_id=e['event_id'], sale_id=e['aggregate_id'], sale_item_id=p['sale_item_id'], expected_version=e['base_version'], expected_draft_event_id=p['expected_draft_event_id'], expected_total_minor=p['previous_total_minor'], expected_price_selection=p['expected_price_selection'], action=p['action'], user_id=e['user_id'], device_id=e['device_id'], changed_at_ms=millis)
    if p['action'] == 'set_manual':
        cmd.update(unit_price_minor=p['after']['unit_price_minor'], reason=p['after'][META]['reason'])
    base = dict(active=True, status='borrador', line_active=True, was_cleared=False, sale_id=cmd['sale_id'], sale_item_id=cmd['sale_item_id'], user_id=cmd['user_id'], device_id=cmd['device_id'], version=e['base_version'], last_event_id=p['expected_draft_event_id'], total_minor=p['previous_total_minor'], snapshot=b, pricing_contract_version=p['previous_pricing_contract_version'], pricing_mode=p['pricing_mode'])
    r = transition(dict(command=cmd, base=base, before=b, after=p['after']))
    need(r['status'] == 'applied' and r['total_minor'] == p['total_minor'] and p['pricing_contract_version'] == 3, 'event_result')
    return r['total_minor']

def toggle(p):
    modern = 'payload_version' in p
    if modern:
        need(type(p['payload_version']) is int and p['payload_version'] == 2, 'payload_version')
        need(p['previous_pricing_contract_version'] in [2, 3] and p['pricing_contract_version'] == p['previous_pricing_contract_version'], 'toggle_header')
    need(p['previous_mode'] in ['normal', 'offer'] and p['pricing_mode'] in ['normal', 'offer'] and p['previous_mode'] != p['pricing_mode'], 'mode')
    if p['expected_draft_event_id'] is not None:
        uid(p['expected_draft_event_id'])
    seen = set(); order = -1; before = 0; after = 0
    counts = dict(amount_changed_lines=0, source_only_changed_lines=0, without_offer_lines=0, preserved_exception_lines=0)
    for l in p['lines']:
        uid(l['sale_item_id']); need(l['sale_item_id'] not in seen, 'duplicate_line'); seen.add(l['sale_item_id'])
        integer(l['sort_order']); need(l['sort_order'] > order, 'order'); order = l['sort_order']
        b, a = l['before'], l['after']
        if not modern:
            need(b.get('price_snapshot_version') == a.get('price_snapshot_version') == 2, 'historic_v2_only')
        else:
            need(b.get('price_snapshot_version') in [2, 3] and a.get('price_snapshot_version') == b['price_snapshot_version'], 'toggle_snapshot')
            need(p['pricing_contract_version'] == 3 or b['price_snapshot_version'] == 2, 'line_header')
        before += snapshot(b, p['previous_mode']); after += snapshot(a, p['pricing_mode'])
        expected = copy.deepcopy(b)
        if b['price_selection'] == 'inherit':
            source = 'offer' if p['pricing_mode'] == 'offer' and b['offer_price_minor_snapshot'] is not None else 'normal'
            expected.update(effective_price_source=source, unit_price_minor=b[f'{source}_price_minor_snapshot'])
            counts['without_offer_lines'] += b['offer_price_minor_snapshot'] is None
            counts['amount_changed_lines'] += amount(b) != amount(a)
            counts['source_only_changed_lines'] += amount(b) == amount(a) and b['effective_price_source'] != a['effective_price_source']
        else:
            counts['preserved_exception_lines'] += 1
        need(a == expected, 'toggle_mutation')
    integer(before); integer(after)
    need(before == p['previous_total_minor'] and after == p['total_minor'], 'toggle_total')
    return counts

def history(v):
    s, h = v['snapshot'], v['price_history']
    snapshot(s, v['pricing_mode'])
    need(h is not None and h['event_id'] == s['price_configuration_event_id'], 'history_missing')
    need(h['product_id'] == v['product_id'] and h['variant_id'] == s['variant_id'], 'history_identity')
    for key in ['normal_price_minor_snapshot', 'offer_price_minor_snapshot', 'standard_cost_minor_snapshot', 'sale_mode_snapshot', 'price_reference_quantity_atomic_snapshot']:
        need(h[key] == s[key], 'history_changed')
    return True

def capability(v):
    need(v['mode'] in ['standalone', 'server_sync'], 'mode')
    local = v['local_reader_schema_ready'] and v['edits_enabled']
    remote = (v['cached_endpoint'] == v['endpoint'] and 'line_pricing_v1' in v['cached_capabilities'] and 'offer_pricing_v2' in v['cached_capabilities'] and v['all_readers_accredited'])
    return {'may_create_selection': bool(local and (v['mode'] == 'standalone' or remote)), 'remote_calls_during_edit': 0, 'preserve_existing_v3': True}

CHECKS = {'capability': lambda c: capability(c['input']), 'snapshot': lambda c: snapshot(c['input'], c.get('pricing_mode')),
          'sale': lambda c: sale(c['input']), 'transition': transition,
          'event': lambda c: local_event(c['input']),
          'toggle': lambda c: toggle(c['input']),
          'reason': lambda c: reason(c['input'], normalize=True),
          'history': lambda c: history(c['input'])}

def verify(data):
    need(data['contract'] == 'line_pricing_v1' and data['fixture_version'] == 1, 'corpus_version')
    seen = set(); counts = {}
    for c in data['cases']:
        need(c['id'] not in seen and bool(c['matrix']), 'case_identity'); seen.add(c['id'])
        need(json.loads(json.dumps(c, ensure_ascii=False)) == c, 'json_roundtrip')
        try:
            actual = CHECKS[c['kind']](c)
        except Invalid as e:
            need(c['expected'] == {'error': str(e)}, f"{c['id']}: unexpected {e}; expected {c['expected']}")
        else:
            need(c['expected'] == {'value': actual}, f"{c['id']}: expected {c['expected']}; actual {actual}")
        counts[c['kind']] = counts.get(c['kind'], 0) + 1
    for spec in data['acceptance_specs']:
        need(spec['fixture_ids'] and all(i in seen for i in spec['fixture_ids']), 'spec_reference')
    return counts

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--peer', type=Path, help='Peer repository root; compare all three shared files byte-for-byte')
    parser.add_argument('--self-test', action='store_true', help='Ensure oracle rejects altered totals, evidence, selection and expected verdicts')
    args = parser.parse_args()
    folder = Path(__file__).resolve().parent
    raw = (folder / 'v1.json').read_bytes()
    need(hashlib.sha256(raw).hexdigest() == EXPECTED_SHA256, 'corpus_sha256')
    data = json.loads(raw)
    counts = verify(data)
    if args.peer:
        for name in ['v1.json', 'verify.py', 'README.md']:
            need((folder / name).read_bytes() == (args.peer / 'contracts/line_pricing' / name).read_bytes(), f'peer_diff:{name}')
    if args.self_test:
        # Independent mutations of good snapshots and a bad expected verdict.
        good = next(c for c in data['cases'] if c['id'] == 'V3-manual')
        for key, bad in [('unit_price_minor', 0), ('price_selection', 'offer'), (META, None)]:
            s = copy.deepcopy(good['input']); s[key] = bad
            try:
                snapshot(s, 'normal')
            except Invalid:
                pass
            else:
                raise Invalid('oracle_missed_mutation:' + key)
        bad = copy.deepcopy(data); bad['cases'][0]['expected'] = {'value': -1}
        try:
            verify(bad)
        except Invalid:
            pass
        else:
            raise Invalid('oracle_missed_expected_mutation')
    print(json.dumps({'status': 'PASS', 'scope': 'S1 fixtures only; no production v3 support tested', 'cases': sum(counts.values()), 'by_kind': counts, 'sha256': hashlib.sha256(raw).hexdigest(), 'peer_equal': args.peer is not None, 'self_test': args.self_test}, ensure_ascii=False))

if __name__ == '__main__':
    main()
