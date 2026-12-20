-- Run on a stopped Ombi database snapshot. Each result is one JSON line.
SELECT JSON_OBJECT('kind', 'user', 'id', Id, 'name', UserName,
                   'provider', UserType, 'providerId', ProviderUserId)
FROM AspNetUsers ORDER BY Id;

SELECT JSON_OBJECT('kind', 'movie', 'id', Id, 'user', RequestedUserId,
                   'title', Title, 'tmdb', TheMovieDbId, 'imdb', ImdbId,
                   'date', RequestedDate, 'approved', Approved,
                   'available', Available, 'denied', Denied,
                   'has4k', Has4KRequest, 'date4k', RequestedDate4k,
                   'approved4k', Approved4K, 'available4k', Available4K,
                   'denied4k', Denied4K)
FROM MovieRequests ORDER BY Id;

SELECT JSON_OBJECT('kind', 'tv', 'id', c.Id, 'user', c.RequestedUserId,
                   'title', t.Title, 'tmdb', t.ExternalProviderId,
                   'imdb', t.ImdbId, 'tvdb', t.TvDbId,
                   'date', c.RequestedDate, 'approved', c.Approved,
                   'available', c.Available, 'denied', c.Denied)
FROM ChildRequests c LEFT JOIN TvRequests t ON t.Id = c.ParentRequestId
ORDER BY c.Id;

SELECT JSON_OBJECT('kind', 'season', 'child', s.ChildRequestId,
                   'number', s.SeasonNumber, 'episodes', COUNT(e.Id),
                   'requested', COUNT(CASE WHEN e.Requested = 1 THEN 1 END))
FROM SeasonRequests s LEFT JOIN EpisodeRequests e ON e.SeasonId = s.Id
GROUP BY s.Id, s.ChildRequestId, s.SeasonNumber ORDER BY s.Id;

SELECT JSON_OBJECT('kind', 'end', 'users', (SELECT COUNT(*) FROM AspNetUsers),
                   'movies', (SELECT COUNT(*) FROM MovieRequests),
                   'tv', (SELECT COUNT(*) FROM ChildRequests),
                   'seasons', (SELECT COUNT(*) FROM SeasonRequests));
