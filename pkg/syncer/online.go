package syncer

import (
	"context"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/FoloToy/ai-passport-desktop/pkg/library"
)

const onlinePageSize = 30

// OnlineQuery describes a single server-side paginated query against /api/plays.
type OnlineQuery struct {
	Limit    int
	Offset   int
	Category string
	Tag      string
	Device   string
	Q        string
	Sort     string
}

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

func (m *Manager) rememberOnlinePlays(plays []*remotePlay, replace bool) {
	m.onlineMu.Lock()
	if replace || m.onlinePlays == nil {
		m.onlinePlays = make(map[string]*remotePlay, len(plays))
	}
	for _, p := range plays {
		if p != nil && library.ValidSlug(p.Slug) {
			cp := *p
			m.onlinePlays[p.Slug] = &cp
		}
	}
	m.onlineMu.Unlock()
}

// ClearOnlineCache drops the in-memory online play metadata cache (e.g. after switching origin).
func (m *Manager) ClearOnlineCache() {
	m.onlineMu.Lock()
	m.onlinePlays = map[string]*remotePlay{}
	m.onlineMu.Unlock()
}

func hasLocalPlaysDir(lib library.Library) bool {
	if lib.Root == "" {
		return false
	}
	st, err := os.Stat(filepath.Join(lib.Root, "plays"))
	return err == nil && st.IsDir()
}

func (m *Manager) normalizeOnlinePlay(lib library.Library, hasLocal bool, p *remotePlay) library.Play {
	var local localState
	slugDir := ""
	if hasLocal {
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
	return normalize(p, local, slugDir, m.Client.Origin)
}

func bootstrapTopics(first *listResponse) []library.Topic {
	var topics []library.Topic
	for _, t := range first.DiscoveryTags {
		if t.Enabled && t.Key == "must-play" {
			cnt := t.Count
			if cnt == 0 && first.CategoryCounts != nil {
				cnt = first.CategoryCounts[t.Key]
			}
			topics = append(topics, library.Topic{Key: t.Key, Tag: t.Key, Name: t.Name, Count: cnt, IDs: []int{}})
		}
	}
	for _, t := range first.DiscoveryTabs {
		if t.Enabled && t.Visible && strings.HasPrefix(t.Key, "entry:") {
			key := strings.TrimPrefix(t.Key, "entry:")
			cnt := t.Count
			if cnt == 0 && first.CategoryCounts != nil {
				cnt = first.CategoryCounts[key]
			}
			topics = append(topics, library.Topic{Key: key, Tag: t.Key, Name: t.Name, Count: cnt, IDs: []int{}})
		}
	}
	if topics == nil {
		topics = []library.Topic{}
	}
	return topics
}

// FetchOnlineBootstrap fetches page 0 with bootstrap metadata (first 30 plays,
// official featured picks, hot discovery ranking, category/topic/device counts)
// in ONE fast HTTP request (~0.5-1s), without crawling thousands of plays.
func (m *Manager) FetchOnlineBootstrap(ctx context.Context, lib library.Library) (*library.Index, *listResponse, error) {
	first, err := m.Client.pageWithLimit(ctx, url.Values{"bootstrap": {"true"}}, onlinePageSize, 0)
	if err != nil {
		return nil, nil, err
	}

	hasLocal := hasLocalPlaysDir(lib)
	remember := make([]*remotePlay, 0, len(first.Plays)+24)
	plays := make([]library.Play, 0, len(first.Plays))
	counts := map[string]int{}
	for i := range first.Plays {
		p := &first.Plays[i]
		if !library.ValidSlug(p.Slug) {
			continue
		}
		remember = append(remember, p)
		norm := m.normalizeOnlinePlay(lib, hasLocal, p)
		counts[norm.Category]++
		plays = append(plays, norm)
	}

	var recs []int
	var featured []library.Play
	var ranking []library.Play
	if first.Bootstrap != nil {
		for i := range first.Bootstrap.Recommendations {
			r := &first.Bootstrap.Recommendations[i]
			recs = append(recs, r.ID)
			if library.ValidSlug(r.Slug) {
				remember = append(remember, r)
				featured = append(featured, m.normalizeOnlinePlay(lib, hasLocal, r))
			}
		}
		if first.Bootstrap.Discovery != nil {
			for i := range first.Bootstrap.Discovery.Ranking {
				r := &first.Bootstrap.Discovery.Ranking[i]
				if library.ValidSlug(r.Slug) {
					remember = append(remember, r)
					ranking = append(ranking, m.normalizeOnlinePlay(lib, hasLocal, r))
				}
			}
		}
	}
	m.rememberOnlinePlays(remember, false)

	if recs == nil {
		recs = []int{}
	}
	total := first.Pagination.Total
	if total == 0 {
		total = len(plays)
	}
	idx := &library.Index{
		Origin:          m.Client.Origin,
		SyncedAt:        time.Now().UTC(),
		Complete:        !first.Pagination.HasMore,
		Online:          true,
		Total:           total,
		HasMore:         first.Pagination.HasMore,
		Taxonomy:        first.Taxonomy,
		DeviceCounts:    first.DeviceCounts,
		Topics:          bootstrapTopics(first),
		Recommendations: recs,
		Featured:        featured,
		Ranking:         ranking,
		Plays:           plays,
	}
	for _, c := range library.Categories {
		if first.CategoryCounts != nil {
			c.Count = first.CategoryCounts[c.Key]
		} else {
			c.Count = counts[c.Key]
		}
		idx.Categories = append(idx.Categories, c)
	}
	return idx, first, nil
}

// FetchOnlinePage fetches one server-paginated slice of plays with filters, sort, and search.
func (m *Manager) FetchOnlinePage(ctx context.Context, lib library.Library, q OnlineQuery) (*library.PlayPage, error) {
	limit := q.Limit
	if limit <= 0 {
		limit = onlinePageSize
	}
	if limit > pageSize {
		limit = pageSize
	}
	offset := q.Offset
	if offset < 0 {
		offset = 0
	}
	params := url.Values{}
	if cat := strings.TrimSpace(q.Category); cat != "" && cat != "all" {
		params.Set("category", cat)
	}
	if tag := strings.TrimSpace(q.Tag); tag != "" && tag != "all" {
		params.Set("tag", tag)
	}
	if dev := strings.TrimSpace(q.Device); dev != "" && dev != "all" {
		params.Set("device", dev)
	}
	if query := strings.TrimSpace(q.Q); query != "" {
		if len(query) > 120 {
			query = query[:120]
		}
		params.Set("q", query)
	}
	switch strings.TrimSpace(q.Sort) {
	case "downloads", "hearts", "comments", "newest":
		params.Set("sort", strings.TrimSpace(q.Sort))
	}

	resp, err := m.Client.pageWithLimit(ctx, params, limit, offset)
	if err != nil {
		return nil, err
	}
	hasLocal := hasLocalPlaysDir(lib)
	remember := make([]*remotePlay, 0, len(resp.Plays))
	plays := make([]library.Play, 0, len(resp.Plays))
	for i := range resp.Plays {
		p := &resp.Plays[i]
		if !library.ValidSlug(p.Slug) {
			continue
		}
		remember = append(remember, p)
		plays = append(plays, m.normalizeOnlinePlay(lib, hasLocal, p))
	}
	m.rememberOnlinePlays(remember, false)

	total := resp.Pagination.Total
	if total == 0 && len(plays) > 0 {
		total = offset + len(plays)
	}
	return &library.PlayPage{
		Plays:   plays,
		Total:   total,
		HasMore: resp.Pagination.HasMore,
		Offset:  offset,
	}, nil
}

// FetchOnlinePlay fetches a single play by slug from /api/plays/<slug> on demand.
func (m *Manager) FetchOnlinePlay(ctx context.Context, lib library.Library, slug string) (*library.Play, error) {
	if !library.ValidSlug(slug) {
		return nil, errors.New("invalid play")
	}
	rp, err := m.Client.playDetail(ctx, slug)
	if err != nil {
		return nil, err
	}
	m.rememberOnlinePlays([]*remotePlay{rp}, false)
	play := m.normalizeOnlinePlay(lib, hasLocalPlaysDir(lib), rp)
	return &play, nil
}

// FetchOnlineIndex fetches the full live play catalog directly from the community Web API
// without downloading images or firmware to disk. Used when callers explicitly want a full snapshot.
func (m *Manager) FetchOnlineIndex(ctx context.Context, lib library.Library) (*library.Index, error) {
	first, err := m.Client.page(ctx, url.Values{"bootstrap": {"true"}}, 0)
	if err != nil {
		return nil, err
	}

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

	wg.Add(1)
	go func() {
		defer wg.Done()
		topics = m.fetchTopics(ctx, first, nil)
	}()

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

	valid := make([]*remotePlay, 0, len(plays))
	for i := range plays {
		p := &plays[i]
		if library.ValidSlug(p.Slug) {
			valid = append(valid, p)
		}
	}
	m.rememberOnlinePlays(valid, true)

	if recs == nil {
		recs = []int{}
	}
	if topics == nil {
		topics = []library.Topic{}
	}

	idx := &library.Index{
		Origin:          m.Client.Origin,
		SyncedAt:        time.Now().UTC(),
		Complete:        true,
		Online:          true,
		Total:           len(valid),
		Taxonomy:        first.Taxonomy,
		DeviceCounts:    first.DeviceCounts,
		Topics:          topics,
		Recommendations: recs,
	}
	hasLocal := hasLocalPlaysDir(lib)
	counts := map[string]int{}
	for _, p := range valid {
		play := m.normalizeOnlinePlay(lib, hasLocal, p)
		counts[play.Category]++
		idx.Plays = append(idx.Plays, play)
	}
	for _, c := range library.Categories {
		c.Count = counts[c.Key]
		idx.Categories = append(idx.Categories, c)
	}
	if idx.Plays == nil {
		idx.Plays = []library.Play{}
	}
	return idx, nil
}
