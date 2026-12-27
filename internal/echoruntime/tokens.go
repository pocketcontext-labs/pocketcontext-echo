package echoruntime

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

const (
	IngestTokenHeader = "X-Echo-Ingest-Token"
	IngestTokenPrefix = "echo_ing_"
)

// IngestTokenMeta is the public metadata returned by token.list (never includes hash or secret).
type IngestTokenMeta struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	TokenPrefix string `json:"token_prefix"`
	LastUsedAt  string `json:"last_used_at"`
	RevokedAt   string `json:"revoked_at"`
	Created     string `json:"created"`
	Active      bool   `json:"active"`
}

func hashIngestToken(raw string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(raw)))
	return hex.EncodeToString(sum[:])
}

// CreateIngestToken generates a write-only revocable ingest token, persists only
// its SHA-256 hash and non-secret prefix, and returns the plaintext token once.
func CreateIngestToken(app core.App, label string) (IngestTokenMeta, string, error) {
	label = truncateText(label, 120)
	if label == "" {
		label = "Chrome Extension"
	}
	rawBytes := make([]byte, 24)
	if _, err := rand.Read(rawBytes); err != nil {
		return IngestTokenMeta{}, "", fmt.Errorf("generate ingest token: %w", err)
	}
	secret := IngestTokenPrefix + hex.EncodeToString(rawBytes)
	prefix := secret[:len(IngestTokenPrefix)+8]
	hash := hashIngestToken(secret)

	col, err := app.FindCollectionByNameOrId("ingest_tokens")
	if err != nil {
		return IngestTokenMeta{}, "", err
	}
	rec := core.NewRecord(col)
	rec.Set("label", label)
	rec.Set("token_prefix", prefix)
	rec.Set("token_hash", hash)
	rec.Set("last_used_at", "")
	rec.Set("revoked_at", "")
	if err := app.Save(rec); err != nil {
		return IngestTokenMeta{}, "", err
	}
	return tokenRecordToMeta(rec), secret, nil
}

// ListIngestTokens returns token metadata sorted newest-first without any secret material.
func ListIngestTokens(app core.App) ([]IngestTokenMeta, error) {
	records, err := app.FindAllRecords("ingest_tokens")
	if err != nil {
		return nil, err
	}
	out := make([]IngestTokenMeta, 0, len(records))
	for _, r := range records {
		out = append(out, tokenRecordToMeta(r))
	}
	// Sort newest first by created descending.
	for i := 0; i < len(out); i++ {
		for j := i + 1; j < len(out); j++ {
			if out[j].Created > out[i].Created {
				out[i], out[j] = out[j], out[i]
			}
		}
	}
	return out, nil
}

// RevokeIngestToken marks a token revoked so it can no longer authenticate ingestion.
func RevokeIngestToken(app core.App, id string) (IngestTokenMeta, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return IngestTokenMeta{}, errors.New("token id is required")
	}
	rec, err := app.FindRecordById("ingest_tokens", id)
	if err != nil {
		return IngestTokenMeta{}, errors.New("ingest token not found")
	}
	if rec.GetString("revoked_at") == "" {
		rec.Set("revoked_at", nowUTC())
		if err := app.Save(rec); err != nil {
			return IngestTokenMeta{}, err
		}
	}
	return tokenRecordToMeta(rec), nil
}

// AuthenticateIngestToken validates a raw X-Echo-Ingest-Token value and updates last_used_at.
func AuthenticateIngestToken(app core.App, raw string) (*core.Record, error) {
	raw = strings.TrimSpace(raw)
	if !strings.HasPrefix(raw, IngestTokenPrefix) || len(raw) < len(IngestTokenPrefix)+16 {
		return nil, errors.New("invalid ingest token")
	}
	hash := hashIngestToken(raw)
	rec, err := app.FindFirstRecordByFilter("ingest_tokens", "token_hash = {:hash}", dbx.Params{"hash": hash})
	if err != nil || rec == nil {
		return nil, errors.New("invalid ingest token")
	}
	if strings.TrimSpace(rec.GetString("revoked_at")) != "" {
		return nil, errors.New("ingest token revoked")
	}
	rec.Set("last_used_at", nowUTC())
	_ = app.Save(rec)
	return rec, nil
}

func tokenRecordToMeta(r *core.Record) IngestTokenMeta {
	revoked := strings.TrimSpace(r.GetString("revoked_at"))
	return IngestTokenMeta{
		ID:          r.Id,
		Label:       r.GetString("label"),
		TokenPrefix: r.GetString("token_prefix"),
		LastUsedAt:  r.GetString("last_used_at"),
		RevokedAt:   revoked,
		Created:     r.GetString("created"),
		Active:      revoked == "",
	}
}
