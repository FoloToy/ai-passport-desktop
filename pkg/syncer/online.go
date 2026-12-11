package syncer

import (
	"context"
	"net/url"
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

// FetchOnlineIndex fetches the live play catalog directly from the community API
// without downloading images or firmware to disk (browser-like online mode).
// Previously downloaded local firmware files in lib are still reflected as Ready.
func (m *Manager) FetchOnlineIndex(ctx context.Context, lib library.Library) (*library.Index, error) {
	plays, first, err := m.Client.listAll(ctx, url.Values{}, nil)
	if err != nil {
		return nil, err
	}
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
	m.onlinePlays = bySlug
	m.onlineMu.Unlock()

	topics := m.fetchTopics(ctx, first, nil)
	recs, _ := m.Client.recommendations(ctx)
	if recs == nil {
		recs = []int{}
	}

	idx := &library.Index{
		Origin:          m.Client.Origin,
		SyncedAt:        time.Now().UTC(),
		Complete:        true,
		Taxonomy:        first.Taxonomy,
		DeviceCounts:    first.DeviceCounts,
		Topics:          topics,
		Recommendations: recs,
	}
	if idx.Topics == nil {
		idx.Topics = []library.Topic{}
	}
	counts := map[string]int{}
	for _, p := range valid {
		var local localState
		slugDir := ""
		if lib.Root != "" {
			slugDir = lib.PlayDir(p.Slug)
			if mf := readMeta(lib, p.Slug); mf != nil {
				local = mf.Local
			}
		}
		play := normalize(p, local, slugDir, m.Client.Origin)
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
