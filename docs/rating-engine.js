/* Cinema Vault Rating Engine — shared by Classic and Advanced pages.
 * Vault Rank v1: 65% personal rating + 35% Bayesian IMDb score + up to 0.20
 * freshness bonus. IMDb votes control confidence in the Bayesian score.
 */
(function (root) {
  'use strict';
  const CONFIG = Object.freeze({
    version: 'vault-rank-v1',
    personalWeight: 0.65,
    imdbWeight: 0.35,
    priorRating: 6.5,
    priorVotes: 1000,
    maxFreshnessBonus: 0.20,
    freshnessHalfLifeDays: 1095
  });

  function number(value, fallback = 0) {
    const raw = String(value ?? '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
    const parsed = raw ? Number(raw[0]) : NaN;
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function userRating(movie) {
    return number(movie?.user_rating ?? movie?.raw_csv?.['Your Rating'], 0);
  }

  function imdbRating(movie) {
    return number(movie?.imdb_rating ?? movie?.raw_omdb?.imdbRating, 0);
  }

  function voteCount(movie) {
    return Math.max(0, number(
      movie?.num_votes ?? movie?.raw_csv?.['Num Votes'] ?? movie?.raw_omdb?.imdbVotes,
      0
    ));
  }

  function dateRated(movie) {
    return String(movie?.date_rated || movie?.raw_csv?.['Date Rated'] || '').trim();
  }

  function dateValue(value) {
    const raw = String(value || '').trim();
    if (!raw) return 0;
    const parsed = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00Z` : raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function metrics(movie, now = Date.now()) {
    const personal = Math.max(0, Math.min(10, userRating(movie)));
    const imdb = Math.max(0, Math.min(10, imdbRating(movie)));
    const votes = voteCount(movie);
    const voteConfidence = votes / (votes + CONFIG.priorVotes);
    const rawImdb = imdb > 0 ? imdb : CONFIG.priorRating;
    const bayesianImdb = (voteConfidence * rawImdb) + ((1 - voteConfidence) * CONFIG.priorRating);
    const base = personal > 0
      ? (personal * CONFIG.personalWeight) + (bayesianImdb * CONFIG.imdbWeight)
      : bayesianImdb;

    const ratedAt = dateValue(dateRated(movie));
    const ageDays = ratedAt > 0 ? Math.max(0, (now - ratedAt) / 86400000) : null;
    const freshnessBonus = personal > 0 && ageDays !== null
      ? CONFIG.maxFreshnessBonus * Math.exp(-ageDays / CONFIG.freshnessHalfLifeDays)
      : 0;
    const score = Math.max(0, Math.min(10, base + freshnessBonus));

    return {
      score,
      baseScore: base,
      personalRating: personal,
      imdbRating: imdb,
      bayesianImdb,
      votes,
      voteConfidence,
      freshnessBonus,
      ageDays,
      ratedAt
    };
  }

  function compare(a, b, now = Date.now()) {
    const A = metrics(a, now);
    const B = metrics(b, now);
    return (B.score - A.score)
      || (B.votes - A.votes)
      || ((B.ratedAt || 0) - (A.ratedAt || 0))
      || (B.personalRating - A.personalRating);
  }

  function formatVotes(value) {
    const n = Math.max(0, number(value));
    if (n >= 1000000) return `${(n / 1000000).toFixed(n >= 10000000 ? 0 : 1)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}K`;
    return Math.round(n).toLocaleString('en-US');
  }

  // Date Rated is exported as a calendar date (YYYY-MM-DD). Keep all clients
  // on the same Asia/Tehran calendar so the website and Telegram never differ
  // by one day around midnight or because of the visitor's browser timezone.
  function calendarParts(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    let parts;
    if (match) {
      parts = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
    } else {
      const parsed = new Date(raw);
      if (!Number.isFinite(parsed.getTime())) return null;
      parts = { year: parsed.getUTCFullYear(), month: parsed.getUTCMonth() + 1, day: parsed.getUTCDate() };
    }
    if (parts.month < 1 || parts.month > 12 || parts.day < 1 || parts.day > new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate()) return null;
    return parts;
  }

  function tehranToday(now = Date.now()) {
    const date = new Date(now);
    if (!Number.isFinite(date.getTime())) return null;
    const values = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(date).filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
    return { year: values.year, month: values.month, day: values.day };
  }

  function ordinalDay(parts) {
    return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / 86400000);
  }

  function addCalendarMonths(start, count) {
    const index = start.year * 12 + (start.month - 1) + count;
    const year = Math.floor(index / 12);
    const month = index % 12 + 1;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return { year, month, day: Math.min(start.day, lastDay) };
  }

  function watchAge(movie, now = Date.now()) {
    const ratedDate = dateRated(movie);
    const start = calendarParts(ratedDate);
    const end = tehranToday(now);
    if (!start || !end) return null;

    const difference = ordinalDay(end) - ordinalDay(start);
    if (difference < 0) {
      return { totalDays: Math.abs(difference), years: 0, months: 0, days: Math.abs(difference), isFuture: true, ratedDate };
    }

    let totalMonths = (end.year - start.year) * 12 + (end.month - start.month);
    while (totalMonths > 0 && ordinalDay(addCalendarMonths(start, totalMonths)) > ordinalDay(end)) totalMonths--;
    const anniversary = addCalendarMonths(start, totalMonths);
    const remainderDays = ordinalDay(end) - ordinalDay(anniversary);
    return {
      totalDays: difference,
      years: Math.floor(totalMonths / 12),
      months: totalMonths % 12,
      days: remainderDays,
      isFuture: false,
      ratedDate
    };
  }

  function formatWatchAge(movie, now = Date.now(), locale = 'fa-IR') {
    const age = watchAge(movie, now);
    if (!age) return null;
    const isPersian = String(locale).toLowerCase().startsWith('fa');
    const fmt = value => Math.round(value).toLocaleString(locale);
    if (age.isFuture) {
      return {
        ...age,
        display: isPersian ? `${fmt(age.totalDays)} روز تا تاریخ ثبت` : `in ${fmt(age.totalDays)} days`,
        totalDaysLabel: isPersian ? `${fmt(age.totalDays)} روز تا آن تاریخ` : `${fmt(age.totalDays)} days until then`,
        title: isPersian ? `مبنای محاسبه: Date Rated (${age.ratedDate})` : `Based on Date Rated (${age.ratedDate})`
      };
    }
    if (age.totalDays === 0) {
      return {
        ...age,
        display: isPersian ? 'امروز' : 'Today',
        totalDaysLabel: isPersian ? '۰ روز گذشته' : '0 days elapsed',
        title: isPersian ? `مبنای محاسبه: Date Rated (${age.ratedDate})` : `Based on Date Rated (${age.ratedDate})`
      };
    }

    const parts = [];
    if (age.years) parts.push(isPersian ? `${fmt(age.years)} سال` : `${fmt(age.years)} ${age.years === 1 ? 'year' : 'years'}`);
    if (age.months) parts.push(isPersian ? `${fmt(age.months)} ماه` : `${fmt(age.months)} ${age.months === 1 ? 'month' : 'months'}`);
    if (age.days) parts.push(isPersian ? `${fmt(age.days)} روز` : `${fmt(age.days)} ${age.days === 1 ? 'day' : 'days'}`);
    if (!parts.length) parts.push(isPersian ? `${fmt(age.totalDays)} روز` : `${fmt(age.totalDays)} days`);
    return {
      ...age,
      display: `${parts.join(isPersian ? ' و ' : ', ')}${isPersian ? ' پیش' : ' ago'}`,
      totalDaysLabel: isPersian ? `${fmt(age.totalDays)} روز گذشته` : `${fmt(age.totalDays)} days elapsed`,
      title: isPersian ? `مبنای محاسبه: Date Rated (${age.ratedDate})` : `Based on Date Rated (${age.ratedDate})`
    };
  }

  root.CinemaVaultRating = Object.freeze({ CONFIG, metrics, compare, voteCount, dateRated, dateValue, formatVotes, watchAge, formatWatchAge });
})(typeof window !== 'undefined' ? window : globalThis);
