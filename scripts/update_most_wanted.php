<?php
/**
 * Nightly copy of Club Log's DXCC Most Wanted list in data/most_wanted.json:
 * the current DXCC entity codes, most wanted first. dxcc-list.php shows the
 * entities a station has not confirmed in this order.
 *
 * sync_daily.sh runs this every night. On failure the previous file is kept.
 */

require __DIR__ . '/common.php';
requireCliOrToken(true); // shared by all stations

const MOST_WANTED_URL = 'https://clublog.org/mostwanted.php?api=1';
const MIN_WANTED = 300; // sanity check: the list has about 340 entities

echo "=== DXCC Most Wanted update ===\n";

$body = httpRequest(MOST_WANTED_URL);
if ($body === null) {
    fail('cannot download ' . MOST_WANTED_URL);
}

// The answer is {"1":"344","2":"123",...}: rank => DXCC entity code.
$ranks = json_decode($body, true);
$codes = [];
if (is_array($ranks)) {
    foreach ($ranks as $rank => $code) {
        if (ctype_digit((string)$rank) && ctype_digit((string)$code) && (int)$code > 0) {
            $codes[(int)$rank] = (int)$code;
        }
    }
}
if (count($codes) < MIN_WANTED) {
    fail('unexpected Most Wanted content: only ' . count($codes) . ' entities found');
}
ksort($codes);

writeJson(QSOMAP_DATA . '/most_wanted.json', ['updated' => date('Ymd'), 'codes' => array_values(array_unique($codes))]);
echo count($codes) . " entities saved to data/most_wanted.json\n";
