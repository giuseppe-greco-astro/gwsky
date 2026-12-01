/* GRAWITA completeness of a galaxy catalogue in the B band (GALAXY-COMPLETENESS-01).
 *
 * What it computes. Given the galaxies that lie inside the credible volume of a GW sky map and the size of that volume
 * in Mpc³:
 *   - the histogram of their absolute B magnitudes (the width of the bins is chosen by Knuth's rule);
 *   - for the same bins, the number of galaxies a Schechter luminosity function expects in that volume, for two sets
 *     of parameters: the GLADEnet B-band fit and the one of Gehrels et al. (2016);
 *   - one number, the completeness: the B luminosity of the catalogue divided by the B luminosity the Schechter
 *     function expects in the volume.
 * Where the points of the histogram fall below the curve, the catalogue is missing galaxies of that luminosity. A range
 * of adjacent bins chosen on the graph is a range of absolute magnitude, by which the galaxies can then be selected
 * (rangeOfBins, inRange, countInRange).
 *
 * Where it comes from. It is the port to plain JavaScript of GWsky, src/science/completeness/gladenetCompleteness.js
 * (commit f28a1dd), itself the port of the GLADEnet calculation: the same formulas, the same numbers, the same binning
 * (Astropy's knuth_bin_width: its objective and scipy's one-dimensional Nelder-Mead). The two helpers for a range of
 * bins follow src/components/common/CompletenessChart.jsx and src/science/completeness/catalogDisplaySelection.js.
 * GWsky takes the gamma function from a library; here it is written out (Stirling's series above 15, the recurrence
 * below). tests/verify_galaxy_completeness_node.js compares the results with numbers recorded from GWsky itself.
 *
 * What it is not. Not a probability that a galaxy is the host. No cosmology beyond the distances of the catalogue: the
 * absolute magnitudes are taken as they are. The expected counts assume galaxies spread uniformly in the volume, with
 * one luminosity function everywhere: a real volume holds clusters and voids. A galaxy counts only if it has both the
 * apparent and the absolute B magnitude, as in GLADEnet; a missing value is never read as 0.
 *
 * No DOM, no network, nothing stored. */
(function (global) {
'use strict';
const GLADENET_B_BAND = Object.freeze({ h: 0.674, solarLuminosityErgPerSec: 2.16e33, solarAbsoluteMagnitude: 5.48, phiStar: 1.69e-2 * 0.674 ** 3, alpha: -1.03, mStar: -20.59 });
const GEHRELS_2016_B_BAND = Object.freeze({ h: 0.674, phiStar: 1.6e-2 * 0.674 ** 3, alpha: -1.07, mStar: -20.47 });
const KNUTH_METHOD = 'Knuth (Astropy-compatible objective + Nelder-Mead)';

// A magnitude as a number, or NaN: a missing value (null, undefined, an empty text) is not 0.
function magnitude(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return value.trim() === '' ? NaN : Number(value);
  return NaN;
}

/* ---- the gamma function ---------------------------------------------------------------------------------------- */
const HALF_LOG_TWO_PI = 0.9189385332046727;   // ln(2π) / 2
const STIRLING_FROM = 15;
function assertLogGammaDomain(value) { if (!Number.isFinite(value) || value <= 0) throw new Error('logGamma requires a finite positive argument.'); }
// ln Γ(x) for x >= 15: Stirling's series; the first term left out is below 1e-17.
function stirling(x) {
  const w = 1 / (x * x);
  const series = (1 / 12 + w * (-1 / 360 + w * (1 / 1260 + w * (-1 / 1680 + w * (1 / 1188 + w * (-691 / 360360 + w * (1 / 156))))))) / x;
  return (x - 0.5) * Math.log(x) - x + HALF_LOG_TWO_PI + series;
}
/** Natural logarithm of the gamma function, for a finite positive argument. */
function logGamma(value) {
  assertLogGammaDomain(value);
  if (value === 1 || value === 2) return 0;
  if (value >= STIRLING_FROM) return stirling(value);
  // Γ(x) = Γ(x + n) / (x (x + 1) ... (x + n - 1)), with x + n >= 15
  let x = value, product = 1;
  while (x < STIRLING_FROM) { product *= x; x += 1; }
  return stirling(x) - Math.log(product);
}
/** Gamma function, for a finite positive argument. Whole numbers give the exact factorial as far as a number can hold it. */
function gamma(value) {
  assertLogGammaDomain(value);
  if (Number.isInteger(value) && value <= 171) { let f = 1; for (let k = 2; k < value; k++) f *= k; return f; }
  if (value >= STIRLING_FROM) return Math.exp(stirling(value));
  let x = value, product = 1;
  while (x < STIRLING_FROM) { product *= x; x += 1; }
  return Math.exp(stirling(x)) / product;
}

/* ---- luminosities and the Schechter function -------------------------------------------------------------------- */
function bBandLuminosityFromAbsoluteMagnitude(absoluteMagnitude, { solarLuminosityErgPerSec = GLADENET_B_BAND.solarLuminosityErgPerSec, solarAbsoluteMagnitude = GLADENET_B_BAND.solarAbsoluteMagnitude } = {}) {
  const m = magnitude(absoluteMagnitude);
  if (!Number.isFinite(m)) return NaN;
  return solarLuminosityErgPerSec * 10 ** ((solarAbsoluteMagnitude - m) / 2.5);
}
function characteristicLuminosity({ mStar = GLADENET_B_BAND.mStar, solarLuminosityErgPerSec = GLADENET_B_BAND.solarLuminosityErgPerSec, solarAbsoluteMagnitude = GLADENET_B_BAND.solarAbsoluteMagnitude } = {}) {
  return bBandLuminosityFromAbsoluteMagnitude(mStar, { solarLuminosityErgPerSec, solarAbsoluteMagnitude });
}
// GLADEnet's Schechter_Mag(): X = 10^(0.4 (M* - M)); Phi(M) = 0.4 ln(10) phi* exp(-X) X^(alpha + 1);
// galaxies expected in a bin = Phi(M) × volume × width of the bin.
function schechterMagnitudeExpectedCount(absoluteMagnitude, volumeMpc3, binWidthMagnitude, { phiStar = GLADENET_B_BAND.phiStar, mStar = GLADENET_B_BAND.mStar, alpha = GLADENET_B_BAND.alpha } = {}) {
  const m = magnitude(absoluteMagnitude), volume = Number(volumeMpc3), binWidth = Number(binWidthMagnitude);
  if (![m, volume, binWidth, phiStar, mStar, alpha].every(Number.isFinite)) return NaN;
  if (volume < 0 || binWidth <= 0 || phiStar < 0) return NaN;
  const x = 10 ** (0.4 * (mStar - m));
  const phi = 0.4 * Math.log(10) * phiStar * Math.exp(-x) * x ** (alpha + 1);
  return phi * volume * binWidth;
}
// GLADEnet's luminosity_from_schechter_function(): Γ(alpha + 2) phi* L* × volume (alpha + 2 > 0, so the incomplete
// gamma function of the original is the whole one).
function expectedIntegratedLuminosity(volumeMpc3, { phiStar = GLADENET_B_BAND.phiStar, alpha = GLADENET_B_BAND.alpha, lStar = characteristicLuminosity() } = {}) {
  const volume = Number(volumeMpc3);
  if (![volume, phiStar, alpha, lStar].every(Number.isFinite)) return NaN;
  if (volume < 0 || phiStar < 0 || lStar < 0 || alpha + 2 <= 0) return NaN;
  return gamma(alpha + 2) * phiStar * lStar * volume;
}
function luminosityCompletenessCoefficient(catalogLuminosity, expectedLuminosity) {
  const catalog = Number(catalogLuminosity), expected = Number(expectedLuminosity);
  if (!Number.isFinite(catalog) || !Number.isFinite(expected) || expected <= 0) return NaN;
  return catalog / expected;
}
function totalCatalogLuminosity(absoluteMagnitudes) {
  let sum = 0, count = 0;
  for (const value of absoluteMagnitudes ?? []) {
    const luminosity = bBandLuminosityFromAbsoluteMagnitude(value);
    if (!Number.isFinite(luminosity)) continue;
    sum += luminosity; count += 1;
  }
  return { luminosity: sum, count };
}

/* ---- the bins: Knuth's rule, as Astropy computes it ------------------------------------------------------------- */
function percentileSorted(sorted, percentile) {
  if (!sorted.length) return NaN;
  if (sorted.length === 1) return sorted[0];
  const position = (sorted.length - 1) * percentile, lower = Math.floor(position), upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}
function histogramCounts(values, edges) {
  const counts = new Array(Math.max(0, edges.length - 1)).fill(0);
  if (!counts.length) return counts;
  const min = edges[0], max = edges[edges.length - 1], width = (max - min) / counts.length;
  if (!(width > 0)) return counts;
  for (const value of values) {
    if (!Number.isFinite(value) || value < min || value > max) continue;
    let index = Math.floor((value - min) / width);
    if (index === counts.length) index -= 1;
    if (index >= 0 && index < counts.length) counts[index] += 1;
  }
  return counts;
}
function knuthObjective(dataSorted, binCountFloat) {
  const binCount = Math.trunc(binCountFloat);
  if (binCount <= 0) return Number.POSITIVE_INFINITY;
  const min = dataSorted[0], max = dataSorted[dataSorted.length - 1], width = (max - min) / binCount;
  if (!(width > 0)) return Number.POSITIVE_INFINITY;
  const edges = Array.from({ length: binCount + 1 }, (_, index) => min + width * index);
  const counts = histogramCounts(dataSorted, edges), n = dataSorted.length;
  let sum = 0;
  for (const count of counts) sum += logGamma(count + 0.5);
  return -(n * Math.log(binCount) + logGamma(0.5 * binCount) - binCount * logGamma(0.5) - logGamma(n + 0.5 * binCount) + sum);
}
// The one-dimensional Nelder-Mead of scipy.optimize.fmin with its default tolerances, which Astropy's knuth_bin_width uses.
function nelderMead1d(objective, initial, { maxIterations = 200, xTolerance = 1e-4, fTolerance = 1e-4 } = {}) {
  const points = [initial, initial === 0 ? 0.00025 : initial * 1.05], values = points.map(objective);
  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    if (values[1] < values[0]) { let t = points[0]; points[0] = points[1]; points[1] = t; t = values[0]; values[0] = values[1]; values[1] = t; }
    if (Math.abs(points[1] - points[0]) <= xTolerance && Math.abs(values[1] - values[0]) <= fTolerance) return points[0];
    const best = points[0], worst = points[1], reflected = best + (best - worst), reflectedValue = objective(reflected);
    if (reflectedValue < values[0]) {
      const expanded = best + 2 * (reflected - best), expandedValue = objective(expanded);
      if (expandedValue < reflectedValue) { points[1] = expanded; values[1] = expandedValue; } else { points[1] = reflected; values[1] = reflectedValue; }
    } else if (reflectedValue < values[1]) {
      // in one dimension a reflected point between the best and the worst goes through the outside contraction
      const contracted = best + 0.5 * (reflected - best), contractedValue = objective(contracted);
      if (contractedValue <= reflectedValue) { points[1] = contracted; values[1] = contractedValue; }
      else { points[1] = best + 0.5 * (points[1] - best); values[1] = objective(points[1]); }
    } else {
      const contracted = best + 0.5 * (worst - best), contractedValue = objective(contracted);
      if (contractedValue < values[1]) { points[1] = contracted; values[1] = contractedValue; }
      else { points[1] = best + 0.5 * (points[1] - best); values[1] = objective(points[1]); }
    }
  }
  return values[0] <= values[1] ? points[0] : points[1];
}
function knuthBinEdges(values) {
  const data = Array.from(values ?? [], magnitude).filter(Number.isFinite).sort((a, b) => a - b);
  if (data.length < 4) throw new Error('Knuth binning requires at least four finite values.');
  const min = data[0], max = data[data.length - 1];
  if (!(max > min)) throw new Error('Knuth binning requires a non-zero magnitude range.');
  const q25 = percentileSorted(data, 0.25), q75 = percentileSorted(data, 0.75), fdWidth = 2 * (q75 - q25) / Math.cbrt(data.length);
  const fdBinCount = Number.isFinite(fdWidth) && fdWidth > 0 ? Math.max(1, Math.ceil((max - min) / fdWidth)) : Math.max(1, Math.ceil(Math.cbrt(data.length)));
  // Astropy starts the search at the number of edges of the Freedman-Diaconis bins
  const optimum = nelderMead1d(candidate => knuthObjective(data, candidate), fdBinCount + 1);
  const binCount = Math.max(1, Math.trunc(optimum)), width = (max - min) / binCount;
  const edges = Array.from({ length: binCount + 1 }, (_, index) => min + width * index);
  return { width, edges, binCount, optimizerValue: optimum };
}

/* ---- the analysis ------------------------------------------------------------------------------------------------ */
// galaxies: the items of the galaxy panel, with `absB` (absolute B magnitude) and `bmag` (apparent), null when missing.
function analyse({ volumeMpc3, galaxies, absoluteMagnitudeKey = 'absB', apparentMagnitudeKey = 'bmag', gladenetModel = GLADENET_B_BAND, referenceModel = GEHRELS_2016_B_BAND } = {}) {
  const volume = Number(volumeMpc3);
  if (!Number.isFinite(volume) || volume <= 0) throw new Error('A positive GW credible volume in Mpc³ is required.');
  // the sample of GLADEnet: both magnitudes on the same galaxy
  const absoluteMagnitudes = [], apparentMagnitudes = [];
  for (const row of galaxies ?? []) {
    const absolute = magnitude(row?.[absoluteMagnitudeKey]), apparent = magnitude(row?.[apparentMagnitudeKey]);
    if (Number.isFinite(absolute) && Number.isFinite(apparent)) { absoluteMagnitudes.push(absolute); apparentMagnitudes.push(apparent); }
  }
  if (absoluteMagnitudes.length < 4) throw new Error('At least four galaxies with finite apparent and absolute B-band magnitudes are required.');
  const { width, edges, binCount, optimizerValue } = knuthBinEdges(absoluteMagnitudes);
  const observedCounts = histogramCounts(absoluteMagnitudes, edges);
  const centers = edges.slice(0, -1).map((edge, index) => 0.5 * (edge + edges[index + 1]));
  const modelCounts = centers.map(center => schechterMagnitudeExpectedCount(center, volume, width, gladenetModel));
  const referenceCounts = centers.map(center => schechterMagnitudeExpectedCount(center, volume, width, referenceModel));
  const catalog = totalCatalogLuminosity(absoluteMagnitudes);
  const expected = expectedIntegratedLuminosity(volume, { phiStar: gladenetModel.phiStar, alpha: gladenetModel.alpha, lStar: characteristicLuminosity({ mStar: gladenetModel.mStar }) });
  const apparentMagnitudeMean = apparentMagnitudes.length ? apparentMagnitudes.reduce((sum, value) => sum + value, 0) / apparentMagnitudes.length : null;
  return {
    volumeMpc3: volume,
    validGalaxyCount: absoluteMagnitudes.length,
    apparentMagnitudeMean,
    catalogLuminosityErgPerSec: catalog.luminosity,
    expectedLuminosityErgPerSec: expected,
    completenessCoefficient: luminosityCompletenessCoefficient(catalog.luminosity, expected),
    binning: { method: KNUTH_METHOD, width, edges, binCount, optimizerValue },
    points: centers.map((absoluteMagnitude, index) => ({ absoluteMagnitude, observedCount: observedCounts[index], gladenetExpectedCount: modelCounts[index], gehrelsExpectedCount: referenceCounts[index],
      poissonError: Math.sqrt(observedCounts[index]) }))
  };
}

/* ---- a range of adjacent bins, and the galaxies in it ------------------------------------------------------------ */
// The magnitude range of the bins firstIndex..lastIndex of an analysis (in either order; indices outside are brought
// to the first or the last bin): from the lower edge of the first to the upper edge of the last.
function rangeOfBins(analysis, firstIndex, lastIndex) {
  const edges = analysis && analysis.binning && analysis.binning.edges, bins = edges ? edges.length - 1 : 0;
  if (!Array.isArray(edges) || bins < 1) throw new Error('An analysis with its magnitude bins is required.');
  const a = Math.trunc(Number(firstIndex)), b = Math.trunc(Number(lastIndex === undefined ? firstIndex : lastIndex));
  if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error('The bins of a range are given by their numbers.');
  const first = Math.max(0, Math.min(bins - 1, Math.min(a, b))), last = Math.max(0, Math.min(bins - 1, Math.max(a, b)));
  return { min: Number(edges[first]), max: Number(edges[last + 1]), firstIndex: first, lastIndex: last, binCount: last - first + 1 };
}
function limits(range) {
  const min = Number(range && range.min), max = Number(range && range.max);
  if (!range || range.min === null || range.max === null || !Number.isFinite(min) || !Number.isFinite(max)) throw new Error('Finite B-band magnitude limits are required for graph selection.');
  return min <= max ? [min, max] : [max, min];
}
// True for an absolute magnitude inside the range, borders included; false for a missing one.
function inRange(absoluteMagnitude, range) {
  const [lower, upper] = limits(range), m = magnitude(absoluteMagnitude);
  return Number.isFinite(m) && m >= lower && m <= upper;
}
function countInRange(galaxies, range, absoluteMagnitudeKey = 'absB') {
  const [lower, upper] = limits(range);
  let n = 0;
  for (const row of galaxies ?? []) { const m = magnitude(row?.[absoluteMagnitudeKey]); if (Number.isFinite(m) && m >= lower && m <= upper) n += 1; }
  return n;
}

global.GrawitaGalaxyCompleteness = Object.freeze({ GLADENET_B_BAND, GEHRELS_2016_B_BAND, KNUTH_METHOD, logGamma, gamma, bBandLuminosityFromAbsoluteMagnitude, characteristicLuminosity,
  schechterMagnitudeExpectedCount, expectedIntegratedLuminosity, luminosityCompletenessCoefficient, totalCatalogLuminosity, knuthBinEdges, analyse, rangeOfBins, inRange, countInRange });
})(typeof window !== 'undefined' ? window : globalThis);
