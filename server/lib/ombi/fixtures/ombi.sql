-- Minimal projection of Ombi's SQLite and MySQL model snapshots.
CREATE TABLE AspNetUsers (Id varchar(255) PRIMARY KEY, UserName text, UserType int, ProviderUserId text, PasswordHash text);
CREATE TABLE MovieRequests (
  Id int PRIMARY KEY, RequestedUserId text, Title text, TheMovieDbId int, ImdbId text,
  RequestedDate datetime(6), Approved tinyint(1), Available tinyint(1), Denied tinyint(1),
  Has4KRequest tinyint(1), RequestedDate4k datetime(6), Approved4K tinyint(1), Available4K tinyint(1), Denied4K tinyint(1)
);
CREATE TABLE TvRequests (Id int PRIMARY KEY, Title text, ExternalProviderId int, ImdbId text, TvDbId int);
CREATE TABLE ChildRequests (
  Id int PRIMARY KEY, ParentRequestId int, RequestedUserId text, RequestedDate datetime(6),
  Approved tinyint(1), Available tinyint(1), Denied tinyint(1)
);
CREATE TABLE SeasonRequests (Id int PRIMARY KEY, ChildRequestId int, SeasonNumber int);
CREATE TABLE EpisodeRequests (Id int PRIMARY KEY, SeasonId int, Requested tinyint(1));

INSERT INTO AspNetUsers VALUES ('local', 'Example', 1, NULL, 'must-never-export'), ('plex', 'Example', 2, '1', NULL);
INSERT INTO MovieRequests VALUES
  (1, 'local', 'One', 21, 'tt1234567', '2022-01-01 11:30:01.123456', 1, 1, NULL, 1, '2022-01-02 10:00:00', 0, 0, 1),
  (2, 'plex', 'Two', 23, NULL, '0001-01-01 00:00:00', 0, 0, NULL, 1, '2022-02-01 10:00:00', 1, 0, NULL);
INSERT INTO TvRequests VALUES (1, 'Drama', 21, NULL, 31);
INSERT INTO ChildRequests VALUES
  (1, 1, 'local', '2022-01-02 10:00:00', 1, 0, NULL),
  (2, 1, 'local', '2022-01-03 10:00:00', 0, 0, NULL);
INSERT INTO SeasonRequests VALUES (1, 1, 1), (2, 1, 2), (3, 2, 1);
INSERT INTO EpisodeRequests VALUES (1, 1, 0), (2, 1, 1), (3, 2, 0);
