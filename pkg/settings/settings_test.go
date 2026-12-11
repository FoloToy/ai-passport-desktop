package settings

import "testing"

func TestUpdatePersists(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if s.Get().Language != "auto" {
		t.Fatal("default language should be auto")
	}
	if _, err := s.Update(func(c *Settings) { c.Language = "en"; c.LibraryDir = "/x" }); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Update(func(c *Settings) { c.Language = "fr" }); err == nil {
		t.Fatal("invalid language accepted")
	}
	again, _ := Open(dir)
	if got := again.Get(); got.Language != "en" || got.LibraryDir != "/x" {
		t.Fatalf("not persisted: %+v", got)
	}
}

func TestLanguageFrom(t *testing.T) {
	for in, want := range map[string]string{"zh-Hans-CN": "zh", "zh_TW": "zh", "en-CN": "en", "": ""} {
		if got := languageFrom(in); got != want {
			t.Errorf("%q -> %q, want %q", in, got, want)
		}
	}
}

func TestGlobalBuildDefaults(t *testing.T) {
	prev := BuildEdition
	defer func() { BuildEdition = prev }()

	BuildEdition = "cn"
	if IsGlobalBuild() || DefaultOrigin() != OriginCN || ProductName() != AppName {
		t.Fatalf("unexpected CN defaults: global=%v origin=%q name=%q", IsGlobalBuild(), DefaultOrigin(), ProductName())
	}
	if (Settings{}).EffectiveOrigin() != OriginCN {
		t.Fatalf("CN empty origin should default to OriginCN")
	}

	BuildEdition = "global"
	if !IsGlobalBuild() || DefaultOrigin() != OriginGlobal || ProductName() != AppNameGlobal {
		t.Fatalf("unexpected Global defaults: global=%v origin=%q name=%q", IsGlobalBuild(), DefaultOrigin(), ProductName())
	}
	if (Settings{}).EffectiveOrigin() != OriginGlobal {
		t.Fatalf("Global empty origin should default to OriginGlobal")
	}
	if (Settings{Origin: OriginCN}).EffectiveOrigin() != OriginCN {
		t.Fatalf("explicit CN override should be respected")
	}
}
