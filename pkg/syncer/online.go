package syncer

import (
	"context"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/FoloToy/ai-passport-desktop/pkg/library"
)

func (m *Manager) onlinePlay(slug string) *remotePlay {
	m.onlineMu.RLock()
	defer m.onlineMu.RUnlock()
	if m.onlinePlays == nil {
		return nil
	}
	p := m.onlinePlays[slug]
	if p == nil {
		return nil
	}
	cp := *p
	return &cp
}

// ClearOnlineCache drops the in-memory online play metadata cache (e.g. after switching origin).
func (m *Manager) ClearOnlineCache() {
	m.onlineMu.Lock()
	m.onlinePlays = map[string]*remotePlay{}
	m.onlineMu.Unlock()
}

// HasOnlineMore reports whether a bootstrap page requires a follow-up full fetch
// for remaining pages, topic tag memberships, or recommendations.
func (m *Manager) HasOnlineMore(first *listResponse) bool {
	if first == nil {
		return false
	}
	if first.Pagination.HasMore && len(first.Plays) > 0 {
		return true
	}
	if first.Bootstrap == nil {
		return true
	}
	for _, t := range first.DiscoveryTags {
		if t.Enabled && t.Key == "must-play" {
			return true
		}
	}
	for _, t := range first.DiscoveryTabs {
		if t.Enabled && t.Visible && strings.HasPrefix(t.Key, "entry:") {
			return true
		}
	}
	return false
}

// FetchOnlineBootstrap fetches page 0 with bootstrap metadata (first 50 plays +
// full recommendation plays + category/device counts) in a single fast request so
// the UI can render immediately without waiting for dozens of pagination requests.
func (m *Manager) FetchOnlineBootstrap(ctx context.Context, lib library.Library) (*library.Index, *listResponse, error) {
	first, err := m.Client.page(ctx, url.Values{"bootstrap": {"true"}}, 0)
	if err != nil {
		return nil, nil, err
	}

	seen := make(map[int]bool, len(first.Plays)+16)
	plays := make([]remotePlay, 0, len(first.Plays)+16)
	appendPlay := func(p remotePlay) {
		if p.ID != 0 && !seen[p.ID] {
			seen[p.ID] = true
			plays = append(plays, p)
		}
	}
	for _, p := range first.Plays {
		appendPlay(p)
	}
	var recs []int
	if first.Bootstrap != nil {
		for _, r := range first.Bootstrap.Recommendations {
			recs = append(recs, r.ID)
			if library.ValidSlug(r.Slug) {
				appendPlay(r)
			}
		}
	}
	idx := m.buildOnlineIndex(lib, first, plays, nil, recs, !m.HasOnlineMore(first))
	return idx, first, nil
}

// FinishOnlineIndex completes the remaining pages and topic tag memberships
// starting from an already-fetched bootstrap page 0.
func (m *Manager) FinishOnlineIndex(ctx context.Context, lib library.Library, first *listResponse) (*library.Index, error) {
	total := first.Pagination.Total
	var offsets []int
	if first.Pagination.HasMore && len(first.Plays) > 0 {
		if total > len(first.Plays) {
			for off := pageSize; off < total; off += pageSize {
				offsets = append(offsets, off)
			}
		} else {
			offsets = append(offsets, pageSize)
		}
	}

	pageResults := make([][]remotePlay, len(offsets))
	var pageErr error
	var errOnce sync.Once
	var topics []library.Topic
	var recs []int

	var wg sync.WaitGroup
	// Parallel remaining pages (bounded concurrency).
	if len(offsets) > 0 {
		sem := make(chan struct{}, 6)
		for idx, off := range offsets {
			wg.Add(1)
			go func(i, offset int) {
				defer wg.Done()
				sem <- struct{}{}
				defer func() { <-sem }()
				r, pErr := m.Client.page(ctx, url.Values{}, offset)
				if pErr != nil {
					errOnce.Do(func() { pageErr = pErr })
					return
				}
				pageResults[i] = r.Plays
			}(idx, off)
		}
	}

	// Parallel topics fetch.
	wg.Add(1)
	go func() {
		defer wg.Done()
		topics = m.fetchTopics(ctx, first, nil)
	}()

	// Recommendations: reuse bootstrap payload when present, otherwise fetch in parallel.
	if first.Bootstrap != nil {
		for _, r := range first.Bootstrap.Recommendations {
			recs = append(recs, r.ID)
		}
	} else {
		wg.Add(1)
		go func() {
			defer wg.Done()
			recs, _ = m.Client.recommendations(ctx)
		}()
	}

	wg.Wait()
	if pageErr != nil {
		return nil, pageErr
	}

	seen := make(map[int]bool, len(first.Plays)+len(offsets)*pageSize)
	plays := make([]remotePlay, 0, len(first.Plays)+len(offsets)*pageSize)
	appendPlays := func(batch []remotePlay) {
		for _, p := range batch {
			if !seen[p.ID] {
				seen[p.ID] = true
				plays = append(plays, p)
			}
		}
	}
	appendPlays(first.Plays)
	for _, batch := range pageResults {
		appendPlays(batch)
	}
	if first.Bootstrap != nil {
		for _, r := range first.Bootstrap.Recommendations {
			if library.ValidSlug(r.Slug) && !seen[r.ID] {
				seen[r.ID] = true
				plays = append(plays, r)
			}
		}
	}

	return m.buildOnlineIndex(lib, first, plays, topics, recs, true), nil
}

// FetchOnlineIndex fetches the full live play catalog directly from the community Web API
// without downloading images or firmware to disk (matching mobile apps).
// Page 0 requests bootstrap metadata (recommendations + discovery tabs/tags), then
// remaining pages and topic tag memberships load concurrently in parallel.
// Previously cached local firmware files in lib are still reflected as Ready.
func (m *Manager) FetchOnlineIndex(ctx context.Context, lib library.Library) (*library.Index, error) {
	idx, first, err := m.FetchOnlineBootstrap(ctx, lib)
	if err != nil {
		return nil, err
	}
	if !m.HasOnlineMore(first) {
		return idx, nil
	}
	return m.FinishOnlineIndex(ctx, lib, first)
}

func (m *Manager) buildOnlineIndex(lib library.Library, first *listResponse, plays []remotePlay, topics []library.Topic, recs []int, complete bool) *library.Index {
	valid := make([]*remotePlay, 0, len(plays))
	bySlug := make(map[string]*remotePlay, len(plays))
	for i := range plays {
		p := &plays[i]
		if library.ValidSlug(p.Slug) {
			valid = append(valid, p)
			bySlug[p.Slug] = p
		}
	}
	m.onlineMu.Lock()
	if complete || m.onlinePlays == nil {
		m.onlinePlays = bySlug
	} else {
		for slug, p := range bySlug {
			m.onlinePlays[slug] = p
		}
	}
	m.onlineMu.Unlock()

	if recs == nil {
		recs = []int{}
	}
	if topics == nil {
		topics = []library.Topic{}
	}

	idx := &library.Index{
		Origin:          m.Client.Origin,
		SyncedAt:        time.Now().UTC(),
		Complete:        complete,
		Taxonomy:        first.Taxonomy,
		DeviceCounts:    first.DeviceCounts,
		Topics:          topics,
		Recommendations: recs,
	}
	hasLocalPlays := false
	if lib.Root != "" {
		if st, err := os.Stat(filepath.Join(lib.Root, "plays")); err == nil && st.IsDir() {
			hasLocalPlays = true
		}
	}
	counts := map[string]int{}
	for _, p := range valid {
		var local localState
		slugDir := ""
		if hasLocalPlays {
			slugDir = lib.PlayDir(p.Slug)
			if mf := readMeta(lib, p.Slug); mf != nil {
				local = mf.Local
				// In online mode, only mark cached firmware Ready when it matches the live revision/SHA-256.
				if p.Firmware != nil && local.SHA256 != "" &&
					(!strings.EqualFold(local.SHA256, p.Firmware.SHA256) || local.FirmwareSize != p.Firmware.Size) {
					local.SHA256 = ""
					local.FirmwareSize = 0
				}
			}
		}
		play := normalize(p, local, slugDir, m.Client.Origin)
		counts[play.Category]++
		idx.Plays = append(idx.Plays, play)
	}
	for _, c := range library.Categories {
		if !complete && first.CategoryCounts != nil {
			c.Count = first.CategoryCounts[c.Key]
		} else {
			c.Count = counts[c.Key]
		}
		idx.Categories = append(idx.Categories, c)
	}
	if idx.Plays == nil {
		idx.Plays = []library.Play{}
	}
	return idx
}
