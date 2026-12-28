package appconfig

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/pocketcontext-labs/pocketcontext-echo/internal/pocketcontext/server"
	"github.com/pocketcontext-labs/pocketcontext-echo/internal/pocketcontext/sqlread"
)

var sqliteTagOptions = map[string]string{
	"sqlite_math_functions": "ENABLE_MATH_FUNCTIONS",
	"sqlite_percentile":     "ENABLE_PERCENTILE",
	"sqlite_fts5":           "ENABLE_FTS5",
}

var forbiddenSQLiteTags = []string{"sqlite_icu", "icu", "sqlite_userauth", "sqlite_allow_uri_authority", "sqlite_secure_delete",
	"sqlite_secure_delete_fast", "sqlite_vacuum_full", "sqlite_vacuum_incr", "sqlite_foreign_keys", "sqlite_app_armor", "sqlite_os_trace"}

func buildTags(t *testing.T) map[string]bool {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "build-tags.txt"))
	if err != nil {
		t.Fatal(err)
	}
	tags := map[string]bool{}
	for _, tag := range strings.Split(strings.TrimSpace(string(data)), ",") {
		tags[tag] = true
	}
	return tags
}

func TestSQLiteCompileOptions(t *testing.T) {
	tags := buildTags(t)
	for tag := range sqliteTagOptions {
		if !tags[tag] {
			t.Errorf("build-tags.txt lacks %s", tag)
		}
	}
	for tag := range tags {
		if strings.HasPrefix(tag, "sqlite_") {
			if _, known := sqliteTagOptions[tag]; !known {
				t.Errorf("build-tags.txt enables %s, which this test does not check", tag)
			}
		}
	}
	for _, tag := range forbiddenSQLiteTags {
		if tags[tag] {
			t.Errorf("build-tags.txt must not enable %s", tag)
		}
	}

	db, err := sql.Open("sqlite3", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	rows, err := db.Query("SELECT compile_options FROM pragma_compile_options")
	if err != nil {
		t.Fatal(err)
	}
	options := map[string]bool{}
	for rows.Next() {
		var option string
		if err := rows.Scan(&option); err != nil {
			t.Fatal(err)
		}
		option, _, _ = strings.Cut(option, "=")
		options[option] = true
	}
	rows.Close()
	for tag, option := range sqliteTagOptions {
		if option != "" && !options[option] {
			t.Errorf("%s: compile option %s missing", tag, option)
		}
	}
	for _, option := range []string{"USER_AUTHENTICATION", "SECURE_DELETE", "ENABLE_ICU", "DEFAULT_FOREIGN_KEYS", "ENABLE_API_ARMOR"} {
		if options[option] {
			t.Errorf("unexpected compile option %s", option)
		}
	}
	for _, statement := range []string{
		"SELECT round(sqrt(16) + pi(), 2)",
		"SELECT median(value) FROM json_each('[1,2,9]')",
		"CREATE VIRTUAL TABLE probe_fts USING fts5(body)",
		"CREATE TABLE probe(id INTEGER PRIMARY KEY, v)",
		"INSERT INTO probe(v) VALUES (1), (2)",
		"SELECT count(*) FROM pragma_function_list",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Errorf("%s: %v", statement, err)
		}
	}
}

func TestSQLReaderDeniesSQLiteInternalsAndSecrets(t *testing.T) {
	cfg, err := server.LoadConfig(filepath.Join("..", "..", "server.json"))
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "data.db")
	db, err := sql.Open("sqlite3", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`PRAGMA journal_mode=WAL;
		CREATE TABLE users(id TEXT PRIMARY KEY, email TEXT, password TEXT, tokenKey TEXT);
		CREATE TABLE ingest_tokens(id TEXT PRIMARY KEY, label TEXT, token_prefix TEXT, token_hash TEXT, last_used_at TEXT, revoked_at TEXT, created TEXT);
		CREATE TABLE echo_settings(id TEXT PRIMARY KEY, key TEXT, value_json TEXT, updated TEXT);
		CREATE TABLE contacts(id TEXT PRIMARY KEY, natural_key TEXT, jid TEXT, phone TEXT, full_name TEXT, push_name TEXT, about TEXT, notes TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE chats(id TEXT PRIMARY KEY, natural_key TEXT, chat_key TEXT, jid TEXT, chat_type TEXT, is_archived INTEGER, list_order INTEGER, title TEXT, participant_names TEXT, description TEXT, last_message_at TEXT, last_message_preview TEXT, message_count INTEGER, notes TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE chat_members(id TEXT PRIMARY KEY, natural_key TEXT, chat_id TEXT, contact_id TEXT, display_name TEXT, push_name TEXT, phone TEXT, jid TEXT, role TEXT, about TEXT, is_self INTEGER, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE messages(id TEXT PRIMARY KEY, natural_key TEXT, chat_id TEXT, message_uid TEXT, sender_contact_id TEXT, sender_name TEXT, body TEXT, quoted_sender TEXT, quoted_body TEXT, media_type TEXT, sent_at TEXT, sent_precision TEXT, is_from_me INTEGER, source TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE ingest_runs(id TEXT PRIMARY KEY, source TEXT, surface TEXT, items_received INTEGER, items_upserted INTEGER, items_skipped INTEGER, page_url TEXT, created TEXT);
		CREATE VIRTUAL TABLE messages_fts USING fts5(sender_name, body);
		INSERT INTO users VALUES ('account00000001','account@example.localhost','hash-a','key-a');
		INSERT INTO ingest_tokens VALUES ('tok000000000001','Mac Chrome','echo_ing_1234','deadbeef','','','2026-01-01');
		INSERT INTO echo_settings VALUES ('set000000000001','mcp_redirect_exceptions','[]','2026-01-01');
		INSERT INTO contacts VALUES ('cnt000000000001','jid:393401234567@c.us','393401234567@c.us','+39 340 123 4567','Ada Lovelace','Ada','Analytical engine','','2026-01-01','2026-01-01','2026-01-01','2026-01-01');
		INSERT INTO chats VALUES ('cht000000000001','jid:393401234567@c.us','jid:393401234567@c.us','393401234567@c.us','dm',0,1,'Ada Lovelace','','','2026-01-01T10:00:00Z','Hello Echo',12,'','2026-01-01','2026-01-01','2026-01-01','2026-01-01');
		INSERT INTO messages VALUES ('msg000000000001','uid:true_393401234567@c.us_ABC','cht000000000001','true_393401234567@c.us_ABC','cnt000000000001','Ada Lovelace','Hello Echo','','','','2026-01-01T10:00:00Z','second',0,'whatsapp_dom','2026-01-01','2026-01-01','2026-01-01','2026-01-01');
		INSERT INTO messages_fts(sender_name, body) SELECT sender_name, body FROM messages;`); err != nil {
		t.Fatal(err)
	}
	queryCfg := sqlread.Config{Tables: cfg.Tables, Timeout: time.Duration(cfg.TimeoutMS) * time.Millisecond, MaxRows: cfg.MaxRows, MaxBytes: cfg.MaxBytes}
	engine, err := sqlread.New(path, queryCfg)
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	ctx := context.Background()

	r, err := engine.Query(ctx, "SELECT title, message_count FROM chats ORDER BY created")
	if err != nil || len(r.Rows) != 1 || r.Rows[0][0] != "Ada Lovelace" {
		t.Fatalf("allowlisted read: %#v %v", r.Rows, err)
	}
	if r, err := engine.Query(ctx, "SELECT median(message_count), sqrt(4) FROM chats"); err != nil || len(r.Rows) != 1 {
		t.Fatalf("math and percentile functions: %#v %v", r.Rows, err)
	}

	denied := []string{
		"SELECT * FROM ingest_tokens",
		"SELECT token_hash FROM ingest_tokens",
		"SELECT * FROM echo_settings",
		"SELECT * FROM dbstat",
		"SELECT * FROM pragma_table_info('contacts')",
		"SELECT * FROM pragma_compile_options",
		"SELECT * FROM sqlite_schema",
		"SELECT * FROM sqlite_master",
		"SELECT * FROM messages_fts",
		"SELECT * FROM messages_fts_data",
		"SELECT * FROM users",
		"INSERT INTO contacts(id, natural_key) VALUES ('x', 'y')",
		"UPDATE contacts SET full_name = 'changed'",
		"DELETE FROM contacts",
		"DROP TABLE contacts",
		"ATTACH DATABASE ':memory:' AS other",
		"VACUUM INTO 'copy.db'",
		"SELECT 1; DELETE FROM messages",
	}
	for _, query := range denied {
		if r, err := engine.Query(ctx, query); err == nil {
			t.Errorf("reader allowed %q: %#v", query, r.Rows)
		}
	}
}
