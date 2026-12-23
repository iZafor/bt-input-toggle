UUID := bt-input-toggle@izafor.github.io
SCHEMA_FILE := schemas/org.gnome.shell.extensions.bt-input-toggle.gschema.xml
SRC_DIR := src
BUILD_DIR := build
DIST_DIR := dist
INSTALL_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
BUNDLE := $(DIST_DIR)/$(UUID).shell-extension.zip

.PHONY: all build pack install uninstall enable disable test lint check-ego clean

all: pack

build:
	@rm -rf $(BUILD_DIR)
	@mkdir -p $(BUILD_DIR)
	@cp -r $(SRC_DIR)/* $(BUILD_DIR)/
	@glib-compile-schemas --strict $(BUILD_DIR)/schemas
	@echo "Built extension in $(BUILD_DIR)/"

pack:
	@mkdir -p $(DIST_DIR)
	@gnome-extensions pack $(SRC_DIR) \
		--extra-source=lib \
		--schema=$(SCHEMA_FILE) \
		--out-dir=$(DIST_DIR) \
		--force
	@echo "Created EGO-ready extension bundle: $(BUNDLE)"

install: pack
	@gnome-extensions install --force $(BUNDLE)
	@glib-compile-schemas --strict "$(INSTALL_DIR)/schemas"
	@echo "Installed $(UUID) to $(INSTALL_DIR)"
	@echo "Enable with: gnome-extensions enable $(UUID)"
	@echo "(On Wayland, log out and log back in if GNOME Shell has not discovered the new extension yet.)"

uninstall:
	@gnome-extensions disable $(UUID) 2>/dev/null || true
	@rm -rf "$(INSTALL_DIR)"
	@echo "Uninstalled $(UUID)"

enable:
	@gnome-extensions enable $(UUID)

disable:
	@gnome-extensions disable $(UUID)

test: build pack
	@gjs -m tests/test_device_matcher.js
	@gjs -m tests/check_publish_ready.js
	@if command -v node >/dev/null 2>&1; then \
		for f in $(SRC_DIR)/*.js $(SRC_DIR)/lib/*.js tests/*.js; do \
			node --input-type=module --check < "$$f" || exit 1; \
		done; \
	fi
	@if command -v shexli >/dev/null 2>&1; then \
		shexli $(BUNDLE); \
	fi
	@echo "All tests and publish-readiness checks passed."

lint: pack
	@shexli $(BUNDLE)

check-ego: pack
	@gjs -m tests/check_publish_ready.js

clean:
	@rm -rf $(BUILD_DIR) $(DIST_DIR)
