'use strict'

/** A gauge CSV's readings, each its time (ISO 8601, UTC) and its height above chart datum in metres, as the tide table
 *  gives heights. Reads the old logger's export (time,height_cd_m) and Gaugetarn's feed (timestamp,height_m,datum,qc;
 *  docs/gaugetarn-feed.md). A row with no height is left out. */
function parseReadings(text) {
  const [header, ...rows] = text.split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => line.split(','))
  const at = Object.fromEntries(header.map((name, i) => [name.trim(), i]))
  const timeAt = 'timestamp' in at ? at.timestamp : at.time
  const heightAt = 'height_m' in at ? at.height_m : at.height_cd_m
  return rows
    .filter((row) => row[heightAt] !== undefined && row[heightAt].trim() !== '')
    .map((row) => {
      const height = row[heightAt]
      return { at: row[timeAt], cdM: Number(height) }
    })
}

module.exports = { parseReadings }
