db.query(`DELETE /* gap */ FROM "events" WHERE seq=?; UPDATE [records] SET value=?; INSERT INTO ` + '"events" VALUES(?)');
