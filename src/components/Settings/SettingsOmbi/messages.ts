import defineMessages from '@app/utils/defineMessages';

export default defineMessages('components.Settings.Ombi', {
  title: 'Import Ombi History',
  intro:
    'Bring past movie and TV requests into Seerr without starting downloads, sending notifications, or using quotas.',
  file: 'Source',
  direct: 'Ombi API',
  upload: 'Upload File',
  connectHelp:
    'Enter the base URL as seen from Seerr, including any path prefix.',
  keyHelp: 'In Ombi, go to Settings → Configuration → General.',
  url: 'Ombi URL',
  key: 'Ombi API Key',
  credentials:
    'Use HTTPS or a trusted private network. The key stays in memory during this import. Seerr reads the history again before applying your changes.',
  test: 'Test Connection',
  testing: 'Testing…',
  connected:
    'Connected · {movies, plural, one {# movie} other {# movies}} · {shows, plural, one {# show} other {# shows}}',
  fetch: 'Load History',
  fetching: 'Loading History…',
  address:
    'Use an HTTPS address or a private LAN or Docker address. Loopback and link-local addresses are blocked. You can also upload a file.',
  access:
    'Ombi denied administrator access. Check the API key or upload an export.',
  incomplete:
    'Ombi returned incomplete or inconsistent history. Try again with a stable source or upload an export.',
  timeout: 'Ombi took too long to respond. Retry or upload an export.',
  unreachable:
    'Seerr could not reach Ombi directly. Check the URL, certificate, and path prefix. Redirects are blocked.',

  accounts: 'Accounts',
  review: 'Review',
  results: 'Results',
  historyFile: 'History file',
  exportHelp:
    'Run the query on a private database copy with 4K movie columns and TV ExternalProviderId. For Ombi 4.10.2, use the API instead.',
  download: 'Download Export SQL',
  database: 'Ombi database',
  commands:
    'Run the command where you have access to the snapshot. For MySQL or MariaDB, use a private client configuration with read-only access.',
  select: 'Choose JSONL File',
  fileHelp:
    'Up to 4 MiB. Select history.jsonl, never a database backup, SQL file, or credentials.',
  privacy:
    'Keep the export private. It contains account names, provider IDs and request history. Seerr reads it in memory.',
  reading: 'Reading export…',
  busy: 'Working…',
  reset: 'Start Over',
  next: 'Preview Requests',
  back: 'Edit Accounts',
  previous: 'Previous',
  more: 'Next',
  page: 'Page {page} of {total}',
  match: 'Match accounts',
  instructions:
    'Check each match against your original media server. You can assign multiple accounts to one person. Unmapped requests will be skipped.',
  skip: 'Skip this account',
  suggested: 'Suggested',
  collision: 'Multiple provider matches. Verify the account manually.',
  shared: 'Shared destination',
  mapped: '{mapped} of {total} mapped',
  requests: '{count, plural, one {# request} other {# requests}}',
  target: 'Seerr account for {name} ({provider}, Ombi ID {id})',
  ownerId: 'Ombi ID {id}',
  choose: 'Use {name} (#{id})',
  chooseOne: 'Map at least one account to preview requests.',
  restore: 'Load saved choices',
  save: 'Save choices',
  savedHelp:
    'Optional. Keep this file private. It contains account IDs and title corrections for this exact history and destination.',
  invalidChoices:
    'Choose a valid Seerr choices file for this history and destination. Nothing was changed.',
  restored:
    'Loaded {accounts, plural, one {# account mapping} other {# account mappings}} and {titles, plural, one {# title correction} other {# title corrections}}. Review them before continuing.',
  choicesWarning:
    'On repeat imports, use the same accounts and corrections to avoid creating new entries.',
  resultsReport: 'Download results',
  reportHelp:
    'Keep both files private. Choices contain account IDs and title corrections. Results include titles and new Seerr request IDs.',
  correctionConflict: 'A different title already uses this TMDB ID.',
  seeOther: 'Show conflicting request {key}',
  correctionLabel: 'Ombi TMDB {from} → Selected TMDB {to}',
  historyOnly: '{state} in Ombi · Completed history in Seerr',
  historyDenied: 'Denied in Ombi · Declined in Seerr',
  requestId: 'Seerr request #{id}',
  noEpisodes: 'No episode details',
  unmarked: 'No episodes marked',
  potential:
    'Check Seerr request #{id}. It has the same owner, time, quality and seasons but a different title ID.',
  warnings: 'Possible repeats',
  overrideFilter: 'Corrected IDs',
  warningCount:
    '{count, plural, one {# possible repeat} other {# possible repeats}}. Check the matching request IDs before importing.',
  reviewChanges: 'Review corrections',
  change: 'Change ID',
  fix: 'Fix match',
  checkTitle: 'Open TMDB to check #{id}',
  verifyId: 'I verified that TMDB #{id} is the correct {type} for {title}.',
  film: 'movie',
  series: 'series',
  unverified:
    'The title shown comes from Ombi. Seerr does not look up the new title. Check the ID before saving.',
  variants: 'This change applies to both standard and 4K requests.',
  undo: 'Remove correction',
  cancel: 'Cancel',
  updated: 'Preview refreshed for {title}.',
  editing: 'Finish or cancel the open correction before continuing.',
  findEdit: 'Return to correction',
  showing:
    'Showing {visible} of {total} requests. Filters do not change what will be imported.',
  jump: 'Go to confirmation',
  noTmdb: 'No TMDB ID',
  unknown: 'Unknown account',
  local: 'Local',
  system: 'System',
  ready: 'Ready to import',
  imported: 'Imported',
  skipped: 'Skipped',
  duplicates: 'Duplicates',
  movies: 'Movies',
  tv: 'TV requests',
  seasons: 'Seasons',
  all: 'All requests',
  filter: 'Filter requests',
  search: 'Find a title, request ID, or account',
  empty: 'No matching requests.',
  noOwners:
    'No matching requesters were found. Review the skipped rows for details.',
  status:
    'Pending, approved, and available requests become completed history. Denied requests become declined. TV history uses recorded seasons, including partial seasons. New titles have unknown availability until a library scan.',
  verify:
    'Check each title and owner. Ombi titles stay visible when you change the destination ID. Requests on different dates are kept separately.',
  editLabel: '{action} for {title} ({key})',
  override: 'TMDB ID for {title} ({key})',
  refresh: 'Refresh Preview',
  sourceChanged:
    'History or destination accounts changed. Review the new account list and map your requesters again.',
  confirmChanges: 'I checked corrected IDs and any possible duplicates.',
  changed: 'Refresh the preview before importing.',
  confirm:
    'I have a backup and verified the owners and titles. Import only the eligible requests.',
  apply: 'Import {count, plural, one {# Request} other {# Requests}}',
  success: 'Import complete',
  successHelp:
    'View all requests to check the original dates. Skipped entries were left unchanged.',
  history: 'View Requests',
  noEligible:
    'No requests are ready to import. Check the skipped and duplicate rows.',
  invalid:
    'Select a valid JSONL export made with the supplied query. Check the file format and mappings.',
  size: 'The export exceeds a web limit. Use a smaller export or the offline importer.',
  stale:
    'The preview changed or another import is running. Refresh the preview before continuing.',
  denied:
    'Only administrators can import history. Check your session and try again.',
  error: 'Could not verify the result. Preview again before retrying.',
  invalidId: 'Enter a positive TMDB ID up to 2147483647.',
  invalidLine:
    'Check line {line} of the export. Run the supplied query again without column headers.',
  missingOwner: 'No account mapped',
  invalidDate: 'Invalid or future date',
  missingId: 'Missing TMDB ID',
  ambiguous: 'Multiple matches in Seerr',
  blocked: 'Blocklisted title',
  missingSeasons: 'No recorded seasons',
  conflict: 'Conflicting IDs. Verify the TMDB ID.',
  duplicate: 'Duplicate request',
  approved: 'Approved',
  pending: 'Pending',
  available: 'Available',
  declined: 'Declined',
  untitled: 'Untitled',
  episodes: '{requested} of {total} episodes marked',
});
