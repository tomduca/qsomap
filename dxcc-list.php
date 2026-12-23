<?php
/**
 * One station's confirmed DXCC entities, newest first: for each entity the
 * earliest QSO confirmed in LoTW in any mode (date, time, worked callsign,
 * band, mode). The ranking links here from each callsign's list link, with
 * the mode and band of its table.
 *
 *   dxcc-list.php?LU2MET           (also ?station=LU2MET; previous callsigns work too)
 *   &mode=cw                       one mode: phone, cw, rtty or ft8 (default: any mode)
 *   &band=20M                      one band (default: all of them)
 *   &lang=es                       Spanish or English (default: set in admin/)
 *   &theme=light|dark              fixed colors (default: the device's light or dark theme)
 *
 * Public like the ranking: it answers 404 while the ranking is off, and for
 * stations out of it (opted out) or without confirmations. The data comes
 * from dxcc_counts.json ('firsts') and, with a mode or band, from
 * dxcc_firsts.json, so the page does not read the log. The "new since your
 * last visit" highlight only works in the default view (any mode, all bands).
 * A side panel, collapsed by default, lists the current entities not
 * confirmed in the chosen mode and band, in the order of Club Log's DXCC
 * Most Wanted list (data/most_wanted.json, see scripts/update_most_wanted.php).
 */

require __DIR__ . '/scripts/ranking_data.php';

const LIST_TEXTS = [
    'en' => [
        'title' => '%s · confirmed DXCC entities',
        'subtitle' => 'First QSO confirmed in LoTW with each entity, any mode, newest first.',
        'subtitle_filtered' => 'First QSO confirmed in LoTW with each entity in %s, newest first.',
        'any_mode' => 'any mode',
        'on_band' => '%s on %s',
        'all_modes' => 'All modes',
        'all_bands' => 'All bands',
        'show' => 'Show',
        'empty' => 'No confirmed entities.',
        'count' => '%d entities',
        'count_one' => '%d entity',
        'position' => '#',
        'date' => 'QSO date',
        'entity' => 'DXCC entity',
        'callsign' => 'Callsign',
        'band' => 'Band',
        'mode' => 'Mode',
        'deleted_note' => '* Deleted DXCC entity.',
        'source' => 'Data from LoTW, updated every night.',
        'ranking' => 'Ranking',
        'map' => 'DXCC map',
        'unknown' => 'Unknown station.',
        'switch' => 'Ver en español',
        'new_one' => '%d new entity since your last visit',
        'new_many' => '%d new entities since your last visit',
        'new_badge' => 'NEW',
        'mark_seen' => 'Mark as seen',
        'pending' => '%d needed',
        'pending_tag' => 'Most Wanted',
        'pending_note' => 'Current entities not confirmed in %s, in the order of the %s list.',
        'pending_none' => 'Every current entity is confirmed.',
    ],
    'es' => [
        'title' => '%s · entidades DXCC confirmadas',
        'subtitle' => 'Primer QSO confirmado en LoTW con cada entidad, en cualquier modo, de la más reciente a la más antigua.',
        'subtitle_filtered' => 'Primer QSO confirmado en LoTW con cada entidad en %s, de la más reciente a la más antigua.',
        'any_mode' => 'cualquier modo',
        'on_band' => '%s en %s',
        'all_modes' => 'Todos los modos',
        'all_bands' => 'Todas las bandas',
        'show' => 'Mostrar',
        'empty' => 'No hay entidades confirmadas.',
        'count' => '%d entidades',
        'count_one' => '%d entidad',
        'position' => '#',
        'date' => 'Fecha QSO',
        'entity' => 'Entidad DXCC',
        'callsign' => 'Indicativo',
        'band' => 'Banda',
        'mode' => 'Modo',
        'deleted_note' => '* Entidad DXCC borrada (deleted).',
        'source' => 'Datos de LoTW, actualizados cada noche.',
        'ranking' => 'Ranking',
        'map' => 'Mapa DXCC',
        'unknown' => 'Estación desconocida.',
        'switch' => 'View in English',
        'new_one' => '%d entidad nueva desde tu última visita',
        'new_many' => '%d entidades nuevas desde tu última visita',
        'new_badge' => 'NUEVA',
        'mark_seen' => 'Marcar como vistas',
        'pending' => 'Faltan %d',
        'pending_one' => 'Falta %d',
        'pending_tag' => 'Most Wanted',
        'pending_note' => 'Entidades vigentes sin confirmar en %s, en el orden de la lista %s.',
        'pending_none' => 'Todas las entidades vigentes están confirmadas.',
    ],
];

header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-store, max-age=0');

$settings = rankingSettings();
$asked = is_string($_GET['lang'] ?? null) ? $_GET['lang'] : '';
$lang = isset(LIST_TEXTS[$asked]) ? $asked : $settings['lang'];
$text = LIST_TEXTS[$lang];

function esc(string $value): string {
    return htmlspecialchars($value, ENT_QUOTES, 'UTF-8');
}

$call = $settings['enabled'] ? requestedStation() : null;
$counts = $call !== null ? stationDxccCounts($call) : null;
if ($counts === null || empty($counts['firsts'])) {
    http_response_code(404);
    echo '<!doctype html><meta charset="utf-8"><title>DXCC</title><p>' . esc($text['unknown']) . '</p>';
    exit;
}

// Filters, as in the ranking: 'all' or one mode, 'all' or one band. The menus
// offer what this station has confirmed; a value from the URL is kept.
$modeOptions = array_values(array_filter(array_keys(RANKING_MODES), fn(string $option): bool => array_sum($counts['modes'][$option]['all'] ?? []) > 0));
$mode = strtolower((string)($_GET['mode'] ?? 'all'));
$mode = MODE_ALIASES[$mode] ?? $mode;
if (isset(RANKING_MODES[$mode])) {
    $modeOptions = array_values(array_intersect(array_keys(RANKING_MODES), array_merge($modeOptions, [$mode])));
} else {
    $mode = 'all';
}
$countsMode = $mode === 'all' ? RANKING_MIXED : $mode;
$band = strtoupper(trim((string)($_GET['band'] ?? '')));
if (!preg_match('/^(\d+(\.\d+)?(M|CM|MM)|SUBMM)$/', $band)) $band = 'all';
$bands = rankingBands([$call => $counts['modes']], [$countsMode]);
if ($band !== 'all' && !in_array($band, $bands, true)) $bands[] = $band;
$filtered = $mode !== 'all' || $band !== 'all';

$names = dxccNames();
$deleted = array_flip(DELETED_DXCC);
$rows = [];
foreach (($filtered ? stationDxccFirsts($call, $countsMode, $band) : $counts['firsts']) ?? [] as $code => $first) {
    $rows[] = $first + ['code' => (int)$code];
}
usort($rows, fn($a, $b) => [$b['date'] . $b['time'], $a['code']] <=> [$a['date'] . $a['time'], $b['code']]);
$hasDeleted = false;
foreach ($rows as $row) $hasDeleted = $hasDeleted || isset($deleted[$row['code']]);

// Current entities not confirmed in this view, most wanted first. Without the
// Club Log list (first night, or its download never worked) there is no panel.
$mostWanted = readJson(QSOMAP_DATA . '/most_wanted.json')['codes'] ?? [];
$confirmedCodes = array_flip(array_column($rows, 'code'));
$pending = [];
foreach ($mostWanted as $index => $code) {
    $code = (int)$code;
    if (!isset($confirmedCodes[$code]) && !isset($deleted[$code])) $pending[] = ['rank' => $index + 1, 'code' => $code];
}
$extraNames = $mostWanted ? (readJson(QSOMAP_DATA . '/dxcc.json') ?? []) : [];
$entityName = function (int $code) use ($names, $extraNames): string {
    $entity = $names[(string)$code] ?? null;
    return trim(($entity['flag'] ?? '') . ' ' . ($entity['name'] ?? $extraNames[(string)$code] ?? ('DXCC ' . $code)));
};

$theme = in_array($_GET['theme'] ?? '', ['light', 'dark'], true) ? $_GET['theme'] : '';
$otherLang = $lang === 'es' ? 'en' : 'es';
$query = fn(array $extra): string => http_build_query(array_filter(['station' => $call] + $extra + ['lang' => $lang, 'theme' => $theme]));
$filters = ['mode' => $mode === 'all' ? '' : $mode, 'band' => $band === 'all' ? '' : $band];
$switchUrl = 'dxcc-list.php?' . $query($filters + ['lang' => $otherLang]);
$rankingUrl = 'ranking.php?' . http_build_query(array_filter($filters + ['lang' => $lang, 'theme' => $theme]));
$mapUrl = MAP_VIEWS['dxcc']['page'] . '?' . $call . '&pref=' . ($mode === 'all' ? RANKING_MIXED_PREF : RANKING_MODES[$mode]['view']);
$modeName = fn(string $mode): string => $mode === 'all' ? $text['all_modes'] : RANKING_MODES[$mode][$lang];
$bandName = fn(string $band): string => $band === 'all' ? $text['all_bands'] : strtolower($band);
$scope = $mode === 'all' ? $text['any_mode'] : RANKING_MODES[$mode][$lang];
if ($band !== 'all') $scope = sprintf($text['on_band'], $scope, strtolower($band));
$subtitle = $filtered ? sprintf($text['subtitle_filtered'], $scope) : $text['subtitle'];
$formatDate = fn(string $date): string => substr($date, 0, 4) . '-' . substr($date, 4, 2) . '-' . substr($date, 6, 2);
$title = sprintf($text['title'], $call);
?>
<!doctype html>
<html lang="<?= $lang ?>"<?= $theme !== '' ? ' data-theme="' . $theme . '"' : '' ?>>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title><?= esc($title) ?></title>
<style>
/* Same colors as ranking.php: light by default, dark when the device prefers it; ?theme= fixes one. */
:root { color-scheme: light; --text: #111; --muted: #555; --bg: #fff; --line: #ddd; --line-strong: #999; --link: #0645ad; --button: #333; --button-hover: #eee; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) { color-scheme: dark; --text: #e6e8ea; --muted: #9aa4aa; --bg: #15191c; --line: #2f373c; --line-strong: #5a656c; --link: #6cc4cf; --button: #c9d0d4; --button-hover: #2c353b; }
}
:root[data-theme="dark"] { color-scheme: dark; --text: #e6e8ea; --muted: #9aa4aa; --bg: #15191c; --line: #2f373c; --line-strong: #5a656c; --link: #6cc4cf; --button: #c9d0d4; --button-hover: #2c353b; }
body { position: relative; margin: 0; padding: 12px; font: 14px/1.4 Arial, Helvetica, sans-serif; color: var(--text); background: var(--bg); }
h1 { font-size: 18px; margin: 0 0 2px; padding-right: 48px; }
p { margin: 4px 0; }
.subtitle, .note { color: var(--muted); font-size: 12px; }
.links { margin: 8px 0; }
.links a { margin-right: 12px; }
form { margin: 8px 0 0; }
label { display: inline-block; margin: 0 12px 4px 0; }
select, button { font: inherit; }
.table-wrap { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; max-width: 760px; }
th, td { padding: 4px 8px; border-bottom: 1px solid var(--line); text-align: left; white-space: nowrap; }
td.entity { white-space: normal; }
th { border-bottom: 2px solid var(--line-strong); }
td.position, th.position { width: 3em; text-align: right; color: var(--muted); }
a { color: var(--link); text-decoration: none; }
a:hover { text-decoration: underline; }
.lang-switch { position: absolute; top: 12px; right: 12px; padding: 1px 6px; border: 1px solid var(--line-strong); border-radius: 3px; color: var(--button); font-size: 12px; font-weight: bold; }
.lang-switch:hover { background: var(--button-hover); text-decoration: none; }
/* Entities that were not in the list at this browser's last "mark as seen" (localStorage). */
:root { --new-bg: #fff4c2; --new-badge: #8a6d00; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --new-bg: #3a3415; --new-badge: #f0c94a; } }
:root[data-theme="dark"] { --new-bg: #3a3415; --new-badge: #f0c94a; }
tr.new td { background: var(--new-bg); }
.new-badge { margin-left: 6px; color: var(--new-badge); font-size: 11px; font-weight: bold; }
.new-bar { margin: 8px 0; padding: 4px 8px; background: var(--new-bg); max-width: 744px; }
.new-bar a { font-weight: bold; margin-right: 12px; }
.new-bar button { font: inherit; font-size: 12px; padding: 1px 8px; cursor: pointer; }
/* The list, and beside it on wide screens (below on narrow ones) the pending entities. */
.layout { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px 20px; }
.main { flex: 1 1 480px; min-width: 0; max-width: 760px; }
.pending { flex: 0 1 280px; min-width: 220px; position: sticky; top: 12px; border: 1px solid var(--line); border-radius: 4px; }
.pending summary { padding: 6px 10px; cursor: pointer; font-weight: bold; }
.pending summary .tag { color: var(--muted); font-size: 12px; font-weight: normal; }
.pending[open] summary { border-bottom: 1px solid var(--line); }
.pending .note { margin: 6px 10px; }
.pending-list { max-height: calc(100vh - 120px); overflow-y: auto; }
.pending table { max-width: none; }
.pending td { padding: 3px 8px; }
.pending td.position { width: 2.5em; }
@media (max-width: 820px) { .pending { flex-basis: 100%; position: static; } .pending-list { max-height: 60vh; } }
</style>
</head>
<body>
<a class="lang-switch" href="<?= esc($switchUrl) ?>" title="<?= esc($text['switch']) ?>" lang="<?= $otherLang ?>"><?= strtoupper($otherLang) ?></a>
<h1><?= esc($title) ?></h1>
<p class="subtitle"><?= esc($subtitle) ?></p>
<form method="get">
    <input type="hidden" name="station" value="<?= esc($call) ?>">
    <input type="hidden" name="lang" value="<?= esc($lang) ?>">
<?php if ($theme !== ''): ?>
    <input type="hidden" name="theme" value="<?= $theme ?>">
<?php endif; ?>
    <label><?= esc($text['mode']) ?>
        <select name="mode" onchange="this.form.submit()">
            <option value="all"><?= esc($modeName('all')) ?></option>
<?php foreach ($modeOptions as $option): ?>
            <option value="<?= $option ?>"<?= $option === $mode ? ' selected' : '' ?>><?= esc($modeName($option)) ?></option>
<?php endforeach; ?>
        </select>
    </label>
    <label><?= esc($text['band']) ?>
        <select name="band" onchange="this.form.submit()">
            <option value="all"><?= esc($bandName('all')) ?></option>
<?php foreach ($bands as $option): ?>
            <option value="<?= esc($option) ?>"<?= $option === $band ? ' selected' : '' ?>><?= esc($bandName($option)) ?></option>
<?php endforeach; ?>
        </select>
    </label>
    <noscript><button><?= esc($text['show']) ?></button></noscript>
</form>
<p class="links"><strong><?= esc(sprintf($text[count($rows) === 1 ? 'count_one' : 'count'], count($rows))) ?></strong> · <a href="<?= esc($rankingUrl) ?>"><?= esc($text['ranking']) ?></a><a href="<?= esc($mapUrl) ?>" target="_blank" rel="noopener"><?= esc($text['map']) ?></a></p>
<div class="layout">
<div class="main">
<?php if (!$rows): ?>
<p class="note"><?= esc($text['empty']) ?></p>
<?php else: ?>
<?php if (!$filtered): ?>
<p class="new-bar" id="new-bar" hidden><a href="#" id="new-jump"></a><button type="button" id="mark-seen"><?= esc($text['mark_seen']) ?></button></p>
<?php endif; ?>
<div class="table-wrap">
<table>
    <tr><th class="position"><?= esc($text['position']) ?></th><th><?= esc($text['date']) ?></th><th><?= esc($text['entity']) ?></th><th><?= esc($text['callsign']) ?></th><th><?= esc($text['band']) ?></th><th><?= esc($text['mode']) ?></th></tr>
<?php foreach ($rows as $index => $row): ?>
    <tr data-code="<?= $row['code'] ?>"><td class="position"><?= count($rows) - $index ?></td><td><?= esc($formatDate($row['date'])) ?></td><td class="entity"><?= esc($entityName($row['code'])) ?><?= isset($deleted[$row['code']]) ? ' *' : '' ?></td><td><a href="https://www.qrz.com/db/<?= str_replace('%2F', '/', rawurlencode($row['call'])) ?>" target="_blank" rel="noopener"><?= esc($row['call']) ?></a></td><td><?= esc(strtolower($row['band'])) ?></td><td><?= esc($row['mode']) ?></td></tr>
<?php endforeach; ?>
</table>
</div>
<?php endif; ?>
<?php if ($hasDeleted): ?>
<p class="note"><?= esc($text['deleted_note']) ?></p>
<?php endif; ?>
<p class="note"><?= esc($text['source']) ?></p>
</div>
<?php if ($mostWanted): ?>
<details class="pending" id="pending">
    <summary><?= esc(sprintf($text[count($pending) === 1 && isset($text['pending_one']) ? 'pending_one' : 'pending'], count($pending))) ?> <span class="tag">· <?= esc($text['pending_tag']) ?></span></summary>
    <p class="note"><?= sprintf(esc($text['pending_note']), esc($scope), '<a href="https://clublog.org/mostwanted.php" target="_blank" rel="noopener">Club Log Most Wanted</a>') ?></p>
<?php if (!$pending): ?>
    <p class="note"><?= esc($text['pending_none']) ?></p>
<?php else: ?>
    <div class="pending-list">
    <table>
<?php foreach ($pending as $entity): ?>
        <tr><td class="position"><?= $entity['rank'] ?></td><td class="entity"><?= esc($entityName($entity['code'])) ?></td></tr>
<?php endforeach; ?>
    </table>
    </div>
<?php endif; ?>
</details>
<script>
// The panel opens as this browser last left it.
(function () {
    var panel = document.getElementById('pending');
    var key = 'qsomap-dxcc-pending-open';
    try { panel.open = localStorage.getItem(key) === '1'; } catch (e) {}
    panel.addEventListener('toggle', function () {
        try { localStorage.setItem(key, panel.open ? '1' : '0'); } catch (e) {}
    });
})();
</script>
<?php endif; ?>
</div>
<?php if (!$filtered && $rows): ?>
<script>
// Highlights entities this browser has not marked as seen. The first visit only
// records the current list; "Mark as seen" saves the current list again.
(function () {
    var text = <?= json_encode(['one' => $text['new_one'], 'many' => $text['new_many'], 'badge' => $text['new_badge']], JSON_UNESCAPED_UNICODE | JSON_HEX_TAG) ?>;
    var key = 'qsomap-dxcc-seen-' + <?= json_encode($call, JSON_HEX_TAG) ?>;
    var rows = Array.prototype.slice.call(document.querySelectorAll('tr[data-code]'));
    var codes = rows.map(function (row) { return row.getAttribute('data-code'); });
    var save = function () { try { localStorage.setItem(key, JSON.stringify(codes)); } catch (e) {} };
    var seen = null;
    try { seen = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) {}
    if (!Array.isArray(seen)) { save(); return; }
    var known = {};
    seen.forEach(function (code) { known[String(code)] = true; });
    var fresh = rows.filter(function (row) { return !known[row.getAttribute('data-code')]; });
    if (fresh.length === 0) { save(); return; }
    fresh.forEach(function (row) {
        row.className = 'new';
        var badge = document.createElement('span');
        badge.className = 'new-badge';
        badge.textContent = text.badge;
        row.querySelector('td.entity').appendChild(badge);
    });
    var bar = document.getElementById('new-bar');
    var jump = document.getElementById('new-jump');
    var next = 0;
    jump.textContent = (fresh.length === 1 ? text.one : text.many).replace('%d', fresh.length) + ' ↓';
    jump.addEventListener('click', function (event) {
        event.preventDefault();
        fresh[next].scrollIntoView({ behavior: 'smooth', block: 'center' });
        next = (next + 1) % fresh.length;
    });
    document.getElementById('mark-seen').addEventListener('click', function () {
        save();
        fresh.forEach(function (row) {
            row.className = '';
            var badge = row.querySelector('.new-badge');
            if (badge) badge.parentNode.removeChild(badge);
        });
        bar.hidden = true;
    });
    bar.hidden = false;
})();
</script>
<?php endif; ?>
</body>
</html>
