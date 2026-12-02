<?php
/**
 * Club ranking: DXCC entities confirmed in LoTW per station, by mode and band.
 *
 * sync_lotw.php keeps each station's LoTW confirmations in
 * stations/<CALL>/data/lotw_confirmed_<YEAR>.json (nothing from Clublog, and every
 * QSO counts whatever its grid) and writes the per-station totals to
 * stations/<CALL>/data/dxcc_counts.json. ranking.php only reads those small
 * totals, ranks the stations and leaves out the ones the manager opted out
 * (ranking.opt_out in the station's config.json). The manager turns the
 * ranking on or off, and sets its title and default language, in admin/;
 * those settings live in data/ranking_settings.json.
 */

require_once __DIR__ . '/common.php';

const RANKING_SETTINGS_FILE = QSOMAP_DATA . '/ranking_settings.json';

/**
 * Ranking modes: names in each language, the interactive map a callsign links
 * to, and the MODE or SUBMODE values a confirmed QSO matches.
 */
const RANKING_MODES = [
    'phone' => ['en' => 'Phone (SSB, AM, FM)', 'es' => 'Fonía (SSB, AM, FM)', 'view' => 'ssb', 'modes' => ['SSB', 'USB', 'LSB', 'AM', 'FM']],
    'cw' => ['en' => 'CW', 'es' => 'CW', 'view' => 'cw', 'modes' => ['CW']],
    'rtty' => ['en' => 'RTTY', 'es' => 'RTTY', 'view' => 'rtty', 'modes' => ['RTTY']],
    'ft8' => ['en' => 'FT8/FT4', 'es' => 'FT8/FT4', 'view' => 'ft', 'modes' => ['FT8', 'FT4']],
];

/**
 * Key of the all-modes totals in dxcc_counts.json: entities confirmed in any
 * mode, PSK and others included, each counted once (as DXCC Mixed). Its
 * callsign links open the DXCC map without a preferred mode. The tables of
 * one mode link to the DXCC map preferring it (RANKING_MODES 'view', the
 * same keys as its ?pref=).
 */
const RANKING_MIXED = 'mixed';
const RANKING_MIXED_PREF = 'any';

/** Other names accepted for a mode in ?mode= (the map views' names). */
const MODE_ALIASES = ['ssb' => 'phone', 'ft' => 'ft8'];

/**
 * Deleted DXCC entities (ADIF specification, DXCC_Entity_Code enumeration,
 * column "Deleted"). They are confirmed and shown, but do not count for the
 * position. ARRL has not deleted an entity since 2010; new ones are current.
 */
const DELETED_DXCC = [
    2, 8, 19, 23, 25, 26, 28, 30, 39, 42, 44, 55, 57, 58, 59, 67, 68, 81, 85, 93, 101, 102, 113, 115,
    119, 127, 128, 134, 139, 151, 154, 155, 164, 178, 183, 184, 186, 193, 194, 196, 198, 200, 208, 210,
    218, 220, 226, 228, 229, 231, 243, 244, 255, 258, 261, 264, 267, 268, 271, 307, 488, 493,
];

/** Bands from longest to shortest wavelength, the order of the band menu. */
const BAND_ORDER = [
    '2190M', '630M', '560M', '160M', '80M', '60M', '40M', '30M', '20M', '17M', '15M', '12M', '10M',
    '8M', '6M', '5M', '4M', '2M', '1.25M', '70CM', '33CM', '23CM', '13CM', '9CM', '6CM', '3CM',
    '1.25CM', '6MM', '4MM', '2.5MM', '2MM', '1MM', 'SUBMM',
];

/**
 * Format of dxcc_counts.json. Bump it when dxccCounts() changes: totals of an
 * older format are recounted from the confirmations the next time the
 * ranking is shown, so no station has to sync again.
 */
const COUNTS_VERSION = 4;

/** Fields kept from each LoTW confirmation: enough to count entities by mode and band. */
const CONFIRMED_FIELDS = ['CALL', 'QSO_DATE', 'TIME_ON', 'BAND', 'MODE', 'SUBMODE', 'DXCC', 'QSL_RCVD'];

/** Manager settings of the ranking: enabled, title, default language. */
function rankingSettings(): array {
    $settings = readJson(RANKING_SETTINGS_FILE) ?? [];
    return [
        'enabled' => !empty($settings['enabled']),
        'title' => trim((string)($settings['title'] ?? '')),
        'lang' => ($settings['lang'] ?? '') === 'es' ? 'es' : 'en',
    ];
}

function writeRankingSettings(array $settings): void {
    writeJson(RANKING_SETTINGS_FILE, [
        'enabled' => !empty($settings['enabled']),
        'title' => preg_replace('/^(.{0,80}).*$/su', '$1', trim((string)($settings['title'] ?? ''))),
        'lang' => ($settings['lang'] ?? '') === 'es' ? 'es' : 'en',
    ]);
}

/** Whether the manager left a station out of the ranking, from its raw config. */
function rankingOptOut(array $config): bool {
    return !empty($config['ranking']['opt_out']);
}

/** Ranking mode of a QSO (raw ADIF fields), or null if it is in none. */
function rankingMode(array $qso): ?string {
    foreach (RANKING_MODES as $mode => $info) {
        foreach (['MODE', 'SUBMODE'] as $field) {
            if (in_array(strtoupper((string)($qso[$field] ?? '')), $info['modes'], true)) return $mode;
        }
    }
    return null;
}

/**
 * Merge new LoTW confirmations into the current station's year files
 * (lotw_confirmed_<YEAR>.json) and rewrite its dxcc_counts.json. Only
 * QSL_RCVD = Y records are kept. With $partial (a full download that has not
 * got every confirmation yet) the totals are only written if they do not go
 * down, so a station downloaded again keeps its place in the ranking
 * meanwhile. Returns the number of confirmations stored.
 */
function storeLotwConfirmations(array $confirmations, bool $partial = false): int {
    $kept = [];
    foreach ($confirmations as $qso) {
        if (strtoupper((string)($qso['QSL_RCVD'] ?? '')) !== 'Y') continue;
        $kept[] = array_intersect_key($qso, array_flip(CONFIRMED_FIELDS));
    }
    storeQsos(CONFIRMED_FILES, $kept);
    return writeDxccCounts($partial);
}

/**
 * Recount the current station's dxcc_counts.json (and dxcc_firsts.json)
 * from its stored confirmations; with $onlyIfMore, keep the current files if
 * they have more entities. Returns the number of confirmations.
 */
function writeDxccCounts(bool $onlyIfMore = false): int {
    $total = 0;
    $counts = dxccCounts((function () use (&$total) {
        foreach (storedQsos(CONFIRMED_FILES) as $qso) {
            $total++;
            yield $qso;
        }
    })());
    $file = stationData('dxcc_counts.json');
    $entities = fn(?array $data) => (int)($data['modes'][RANKING_MIXED]['all'][0] ?? 0);
    if (!$onlyIfMore || $entities($counts) >= $entities(readJson($file))) writeDxccFiles(dirname($file), $counts);
    return $total;
}

/**
 * Write what dxccCounts() returned: the first QSO per mode and band
 * ('filtered') goes to dxcc_firsts.json, read only by dxcc-list.php, so the
 * ranking keeps reading the small dxcc_counts.json of every station.
 * Returns the counts without 'filtered'.
 */
function writeDxccFiles(string $dir, array $counts): array {
    writeJson("$dir/dxcc_firsts.json", ['version' => $counts['version'], 'generated' => $counts['generated'], 'modes' => $counts['filtered']], false);
    unset($counts['filtered']);
    writeJson("$dir/dxcc_counts.json", $counts);
    return $counts;
}

/**
 * First confirmed QSO with each entity in one ranking mode (or RANKING_MIXED)
 * and band ('all' or e.g. '20M') of a station in the ranking: code => {date,
 * time, call, band, mode}. Null if the station has no such data yet.
 */
function stationDxccFirsts(string $call, string $mode, string $band): ?array {
    $counts = stationDxccCounts($call);
    if ($counts === null) return null;
    if ($mode === RANKING_MIXED && $band === 'all') return $counts['firsts'] ?? null;
    $firsts = readJson(QSOMAP_STATIONS . "/$call/data/dxcc_firsts.json");
    if ($firsts === null) return null;
    return $firsts['modes'][$mode][$band] ?? [];
}

/**
 * Entities confirmed per ranking mode and band ('all' = every band), as
 * [current, deleted] counts, plus RANKING_MIXED for any mode. Code 0 (no
 * entity, e.g. /MM) is ignored. 'firsts' keeps, per entity code, the
 * confirmed QSO with the earliest date and time in any mode
 * ({date YYYYMMDD, time HHMM, call, band, mode}) for dxcc-list.php, and
 * 'filtered' the same per mode and band (mode => band => code => QSO) except
 * RANKING_MIXED/'all', which is 'firsts'; writeDxccFiles() stores it apart.
 */
function dxccCounts(iterable $confirmed): array {
    $deleted = array_flip(DELETED_DXCC);
    $sets = [];
    $firsts = []; // mode => band => code => first QSO
    foreach ($confirmed as $qso) {
        $code = (int)($qso['DXCC'] ?? 0);
        if ($code <= 0) continue;
        $mode = rankingMode($qso);
        $kind = isset($deleted[$code]) ? 1 : 0;
        $band = strtoupper(trim((string)($qso['BAND'] ?? '')));
        $keys = [];
        foreach ($band !== '' ? ['all', $band] : ['all'] as $key) {
            $sets[RANKING_MIXED][$key][$kind][$code] = true;
            $keys[] = [RANKING_MIXED, $key];
            if ($mode !== null) {
                $sets[$mode][$key][$kind][$code] = true;
                $keys[] = [$mode, $key];
            }
        }
        $date = preg_replace('/\D/', '', (string)($qso['QSO_DATE'] ?? ''));
        if (strlen($date) !== 8) continue;
        $time = substr(preg_replace('/\D/', '', (string)($qso['TIME_ON'] ?? '')) . '0000', 0, 4);
        $first = null;
        foreach ($keys as [$setMode, $key]) {
            $kept = $firsts[$setMode][$key][$code] ?? null;
            if ($kept !== null && $kept['date'] . $kept['time'] <= $date . $time) continue;
            if ($first === null) {
                $submode = strtoupper(trim((string)($qso['SUBMODE'] ?? '')));
                $first = [
                    'date' => $date,
                    'time' => $time,
                    'call' => strtoupper(trim((string)($qso['CALL'] ?? ''))),
                    'band' => $band,
                    'mode' => $submode !== '' ? $submode : strtoupper(trim((string)($qso['MODE'] ?? ''))),
                ];
            }
            $firsts[$setMode][$key][$code] = $first;
        }
    }
    $counts = [];
    foreach ($sets as $mode => $bands) {
        foreach ($bands as $band => $kinds) {
            $counts[$mode][$band] = [count($kinds[0] ?? []), count($kinds[1] ?? [])];
        }
    }
    $mixed = $firsts[RANKING_MIXED]['all'] ?? [];
    unset($firsts[RANKING_MIXED]['all']);
    return ['version' => COUNTS_VERSION, 'generated' => date('Y-m-d H:i:s'), 'modes' => $counts, 'firsts' => $mixed, 'filtered' => $firsts];
}

/**
 * Rows of one ranking: stations in the ranking with at least one current
 * entity in $mode and $band, best first. Equal totals share the position
 * (1, 1, 3). Each row: position, call, current, deleted.
 */
function rankingRows(array $stations, string $mode, string $band): array {
    $rows = [];
    foreach ($stations as $call => $counts) {
        [$current, $deleted] = $counts[$mode][$band] ?? [0, 0];
        if ($current > 0) $rows[] = ['call' => $call, 'current' => $current, 'deleted' => $deleted];
    }
    usort($rows, fn($a, $b) => [$b['current'], $a['call']] <=> [$a['current'], $b['call']]);
    foreach ($rows as $index => &$row) {
        $row['position'] = $index > 0 && $rows[$index - 1]['current'] === $row['current'] ? $rows[$index - 1]['position'] : $index + 1;
    }
    unset($row);
    return $rows;
}

/**
 * A station's dxcc_counts.json, recounted from its confirmations if it has
 * an older format; null if the station is out of the ranking (opted out)
 * or has no totals.
 */
function stationDxccCounts(string $call): ?array {
    $config = readJson(QSOMAP_STATIONS . "/$call/config.json") ?? [];
    if (rankingOptOut($config)) return null;
    $file = QSOMAP_STATIONS . "/$call/data/dxcc_counts.json";
    $counts = readJson($file);
    if ($counts !== null && ($counts['version'] ?? 1) < COUNTS_VERSION) {
        if (yearFiles(CONFIRMED_FILES, dirname($file))) {
            $counts = writeDxccFiles(dirname($file), dxccCounts(storedQsos(CONFIRMED_FILES, dirname($file))));
        }
    }
    return $counts;
}

/** dxcc_counts.json modes of every station in the ranking (not opted out), by callsign. */
function rankingStations(): array {
    $stations = [];
    foreach (stationList() as $call) {
        $counts = stationDxccCounts($call);
        if ($counts !== null) $stations[$call] = $counts['modes'] ?? [];
    }
    return $stations;
}

/**
 * Names and flags of the DXCC entities by code, from js/dxcc.js (the list
 * the maps use): code => {name, flag}.
 */
function dxccNames(): array {
    $source = (string)@file_get_contents(QSOMAP_ROOT . '/js/dxcc.js');
    $start = strpos($source, '{');
    $names = $start === false ? null : json_decode(rtrim(substr($source, $start), " \t\r\n;"), true);
    return is_array($names) ? $names : [];
}

/** Bands with any count in $modes among $stations, in BAND_ORDER (unknown bands last). */
function rankingBands(array $stations, array $modes): array {
    $bands = [];
    foreach ($stations as $counts) {
        foreach ($modes as $mode) {
            foreach (array_keys($counts[$mode] ?? []) as $band) {
                if ($band !== 'all') $bands[$band] = true;
            }
        }
    }
    $order = array_flip(BAND_ORDER);
    $bands = array_keys($bands);
    usort($bands, fn($a, $b) => [$order[$a] ?? PHP_INT_MAX, $a] <=> [$order[$b] ?? PHP_INT_MAX, $b]);
    return $bands;
}
