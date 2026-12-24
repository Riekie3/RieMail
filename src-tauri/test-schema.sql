CREATE TABLE _migrations (
      version INTEGER PRIMARY KEY,
      description TEXT,
      applied_at INTEGER DEFAULT (unixepoch())
    );
CREATE TABLE accounts (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        display_name TEXT,
        avatar_url TEXT,
        access_token TEXT,
        refresh_token TEXT,
        token_expires_at INTEGER,
        history_id TEXT,
        last_sync_at INTEGER,
        is_active INTEGER DEFAULT 1,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch())
      , provider TEXT DEFAULT 'gmail_api', imap_host TEXT, imap_port INTEGER, imap_security TEXT, smtp_host TEXT, smtp_port INTEGER, smtp_security TEXT, auth_method TEXT DEFAULT 'oauth', imap_password TEXT, oauth_provider TEXT, oauth_client_id TEXT, oauth_client_secret TEXT, imap_username TEXT, caldav_url TEXT, caldav_username TEXT, caldav_password TEXT, caldav_principal_url TEXT, caldav_home_url TEXT, calendar_provider TEXT, accept_invalid_certs INTEGER DEFAULT 0, smtp_password TEXT, data_file_id TEXT, pop_delete_after_days INTEGER, pop_delete_on_remove INTEGER NOT NULL DEFAULT 0);
CREATE TABLE labels (
        id TEXT NOT NULL,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        color_bg TEXT,
        color_fg TEXT,
        visible INTEGER DEFAULT 1,
        sort_order INTEGER DEFAULT 0, imap_folder_path TEXT, imap_special_use TEXT,
        PRIMARY KEY (account_id, id)
      );
CREATE TABLE threads (
        id TEXT NOT NULL,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        subject TEXT,
        snippet TEXT,
        last_message_at INTEGER,
        message_count INTEGER DEFAULT 0,
        is_read INTEGER DEFAULT 0,
        is_starred INTEGER DEFAULT 0,
        is_important INTEGER DEFAULT 0,
        has_attachments INTEGER DEFAULT 0,
        is_snoozed INTEGER DEFAULT 0,
        snooze_until INTEGER, is_pinned INTEGER DEFAULT 0, is_muted INTEGER DEFAULT 0,
        PRIMARY KEY (account_id, id)
      );
CREATE TABLE thread_labels (
        thread_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        label_id TEXT NOT NULL,
        PRIMARY KEY (account_id, thread_id, label_id),
        FOREIGN KEY (account_id, thread_id) REFERENCES threads(account_id, id) ON DELETE CASCADE
      );
CREATE TABLE messages (
        id TEXT NOT NULL,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL,
        from_address TEXT,
        from_name TEXT,
        to_addresses TEXT,
        cc_addresses TEXT,
        bcc_addresses TEXT,
        reply_to TEXT,
        subject TEXT,
        snippet TEXT,
        date INTEGER NOT NULL,
        is_read INTEGER DEFAULT 0,
        is_starred INTEGER DEFAULT 0,
        body_html TEXT,
        body_text TEXT,
        body_cached INTEGER DEFAULT 0,
        raw_size INTEGER,
        internal_date INTEGER, list_unsubscribe TEXT, list_unsubscribe_post TEXT, auth_results TEXT, message_id_header TEXT, references_header TEXT, in_reply_to_header TEXT, imap_uid INTEGER, imap_folder TEXT,
        PRIMARY KEY (account_id, id),
        FOREIGN KEY (account_id, thread_id) REFERENCES threads(account_id, id) ON DELETE CASCADE
      );
CREATE TABLE attachments (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        filename TEXT,
        mime_type TEXT,
        size INTEGER,
        gmail_attachment_id TEXT,
        content_id TEXT,
        is_inline INTEGER DEFAULT 0,
        local_path TEXT, cached_at INTEGER, cache_size INTEGER, imap_part_id TEXT,
        FOREIGN KEY (account_id, message_id) REFERENCES messages(account_id, id) ON DELETE CASCADE
      );
CREATE TABLE contacts (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        display_name TEXT,
        avatar_url TEXT,
        frequency INTEGER DEFAULT 1,
        last_contacted_at INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch())
      , first_contacted_at INTEGER, notes TEXT);
CREATE TABLE signatures (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        body_html TEXT NOT NULL,
        is_default INTEGER DEFAULT 0,
        sort_order INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch())
      );
CREATE TABLE scheduled_emails (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        to_addresses TEXT NOT NULL,
        cc_addresses TEXT,
        bcc_addresses TEXT,
        subject TEXT,
        body_html TEXT NOT NULL,
        reply_to_message_id TEXT,
        thread_id TEXT,
        scheduled_at INTEGER NOT NULL,
        signature_id TEXT,
        attachment_paths TEXT,
        status TEXT DEFAULT 'pending',
        created_at INTEGER DEFAULT (unixepoch())
      , from_email TEXT, in_reply_to_header TEXT, references_header TEXT);
CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
CREATE VIRTUAL TABLE messages_fts USING fts5(
        subject,
        from_name,
        from_address,
        body_text,
        snippet,
        content='messages',
        content_rowid='rowid',
        tokenize='trigram'
      );
CREATE TABLE filter_rules (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        is_enabled INTEGER DEFAULT 1,
        criteria_json TEXT NOT NULL,
        actions_json TEXT NOT NULL,
        sort_order INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch())
      );
CREATE TABLE templates (
        id TEXT PRIMARY KEY,
        account_id TEXT,
        name TEXT NOT NULL,
        subject TEXT,
        body_html TEXT NOT NULL,
        shortcut TEXT,
        sort_order INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );
CREATE TABLE image_allowlist (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        sender_address TEXT NOT NULL,
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, sender_address)
      );
CREATE TABLE ai_cache (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL,
        type TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, thread_id, type)
      );
CREATE TABLE thread_categories (
        account_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        category TEXT NOT NULL,
        is_manual INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch()),
        PRIMARY KEY (account_id, thread_id),
        FOREIGN KEY (account_id, thread_id) REFERENCES threads(account_id, id) ON DELETE CASCADE
      );
CREATE TABLE calendar_events (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        google_event_id TEXT NOT NULL,
        summary TEXT,
        description TEXT,
        location TEXT,
        start_time INTEGER NOT NULL,
        end_time INTEGER NOT NULL,
        is_all_day INTEGER DEFAULT 0,
        status TEXT DEFAULT 'confirmed',
        organizer_email TEXT,
        attendees_json TEXT,
        html_link TEXT,
        updated_at INTEGER DEFAULT (unixepoch()), calendar_id TEXT REFERENCES calendars(id) ON DELETE CASCADE, remote_event_id TEXT, etag TEXT, ical_data TEXT, uid TEXT,
        UNIQUE(account_id, google_event_id)
      );
CREATE TABLE follow_up_reminders (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        remind_at INTEGER NOT NULL,
        status TEXT DEFAULT 'pending',
        created_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (account_id, thread_id) REFERENCES threads(account_id, id) ON DELETE CASCADE
      );
CREATE TABLE notification_vips (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        email_address TEXT NOT NULL,
        display_name TEXT,
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, email_address)
      );
CREATE TABLE unsubscribe_actions (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL,
        from_address TEXT NOT NULL,
        from_name TEXT,
        method TEXT NOT NULL,
        unsubscribe_url TEXT NOT NULL,
        status TEXT DEFAULT 'subscribed',
        unsubscribed_at INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, from_address)
      );
CREATE TABLE bundle_rules (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        is_bundled INTEGER DEFAULT 1,
        delivery_enabled INTEGER DEFAULT 0,
        delivery_schedule TEXT,
        last_delivered_at INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, category)
      );
CREATE TABLE bundled_threads (
        account_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        category TEXT NOT NULL,
        held_until INTEGER,
        PRIMARY KEY (account_id, thread_id),
        FOREIGN KEY (account_id, thread_id) REFERENCES threads(account_id, id) ON DELETE CASCADE
      );
CREATE TABLE send_as_aliases (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        display_name TEXT,
        reply_to_address TEXT,
        signature_id TEXT,
        is_primary INTEGER DEFAULT 0,
        is_default INTEGER DEFAULT 0,
        treat_as_alias INTEGER DEFAULT 1,
        verification_status TEXT DEFAULT 'accepted',
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, email)
      );
CREATE TABLE smart_folders (
        id TEXT PRIMARY KEY,
        account_id TEXT,
        name TEXT NOT NULL,
        query TEXT NOT NULL,
        icon TEXT DEFAULT 'Search',
        color TEXT,
        sort_order INTEGER DEFAULT 0,
        is_default INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );
CREATE TABLE link_scan_results (
        message_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        result_json TEXT NOT NULL,
        scanned_at INTEGER DEFAULT (unixepoch()),
        PRIMARY KEY (account_id, message_id)
      );
CREATE TABLE phishing_allowlist (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        sender_address TEXT NOT NULL,
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, sender_address)
      );
CREATE TABLE quick_steps (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        shortcut TEXT,
        actions_json TEXT NOT NULL,
        icon TEXT,
        is_enabled INTEGER DEFAULT 1,
        continue_on_error INTEGER DEFAULT 0,
        sort_order INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch())
      );
CREATE TABLE folder_sync_state (
        account_id TEXT NOT NULL,
        folder_path TEXT NOT NULL,
        uidvalidity INTEGER,
        last_uid INTEGER DEFAULT 0,
        modseq INTEGER,
        last_sync_at INTEGER,
        PRIMARY KEY (account_id, folder_path),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );
CREATE TABLE pending_operations (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        operation_type TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        params TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        retry_count INTEGER DEFAULT 0,
        max_retries INTEGER DEFAULT 10,
        next_retry_at INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        error_message TEXT
      );
CREATE TABLE local_drafts (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        to_addresses TEXT,
        cc_addresses TEXT,
        bcc_addresses TEXT,
        subject TEXT,
        body_html TEXT,
        reply_to_message_id TEXT,
        thread_id TEXT,
        from_email TEXT,
        signature_id TEXT,
        remote_draft_id TEXT,
        attachments TEXT,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch()),
        sync_status TEXT DEFAULT 'pending'
      );
CREATE TABLE writing_style_profiles (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        profile_text TEXT NOT NULL,
        sample_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id)
      );
CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        account_id TEXT,
        title TEXT NOT NULL,
        description TEXT,
        priority TEXT DEFAULT 'none',
        is_completed INTEGER DEFAULT 0,
        completed_at INTEGER,
        due_date INTEGER,
        parent_id TEXT,
        thread_id TEXT,
        thread_account_id TEXT,
        sort_order INTEGER DEFAULT 0,
        recurrence_rule TEXT,
        next_recurrence_at INTEGER,
        tags_json TEXT DEFAULT '[]',
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (parent_id) REFERENCES tasks(id) ON DELETE CASCADE
      );
CREATE TABLE task_tags (
        tag TEXT NOT NULL,
        account_id TEXT,
        color TEXT,
        sort_order INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch()),
        PRIMARY KEY (tag, account_id)
      );
CREATE TABLE calendars (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        provider TEXT NOT NULL DEFAULT 'google',
        remote_id TEXT NOT NULL,
        display_name TEXT,
        color TEXT,
        is_primary INTEGER DEFAULT 0,
        is_visible INTEGER DEFAULT 1,
        sync_token TEXT,
        ctag TEXT,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, remote_id)
      );
CREATE TABLE smart_label_rules (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        label_id TEXT NOT NULL,
        ai_description TEXT NOT NULL,
        criteria_json TEXT,
        is_enabled INTEGER DEFAULT 1,
        sort_order INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch())
      );
CREATE TABLE data_files (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL UNIQUE,
        last_error TEXT
      );
CREATE TABLE pop3_uidls (
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        uidl TEXT NOT NULL,
        message_id TEXT NOT NULL,
        downloaded_at INTEGER NOT NULL,
        deleted_from_server INTEGER NOT NULL DEFAULT 0, delete_requested INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (account_id, uidl)
      );
CREATE TABLE data_file_changes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL,
        table_name TEXT NOT NULL,
        row_key TEXT NOT NULL
      );
CREATE INDEX idx_labels_account ON labels(account_id);
CREATE INDEX idx_threads_date ON threads(account_id, last_message_at DESC);
CREATE INDEX idx_threads_snoozed ON threads(is_snoozed, snooze_until);
CREATE INDEX idx_thread_labels_label ON thread_labels(account_id, label_id);
CREATE INDEX idx_messages_thread ON messages(account_id, thread_id, date ASC);
CREATE INDEX idx_messages_date ON messages(account_id, date DESC);
CREATE INDEX idx_messages_from ON messages(from_address);
CREATE INDEX idx_attachments_message ON attachments(account_id, message_id);
CREATE INDEX idx_attachments_cid ON attachments(content_id);
CREATE INDEX idx_contacts_email ON contacts(email);
CREATE INDEX idx_contacts_frequency ON contacts(frequency DESC);
CREATE INDEX idx_scheduled_status ON scheduled_emails(status, scheduled_at);
CREATE INDEX idx_filter_rules_account ON filter_rules(account_id);
CREATE INDEX idx_templates_account ON templates(account_id);
CREATE INDEX idx_image_allowlist_sender ON image_allowlist(account_id, sender_address);
CREATE INDEX idx_threads_pinned ON threads(account_id, is_pinned DESC, last_message_at DESC);
CREATE INDEX idx_ai_cache_lookup ON ai_cache(account_id, thread_id, type);
CREATE INDEX idx_thread_categories_cat ON thread_categories(account_id, category);
CREATE INDEX idx_cal_events_time ON calendar_events(account_id, start_time, end_time);
CREATE INDEX idx_followup_status ON follow_up_reminders(status, remind_at);
CREATE INDEX idx_followup_thread ON follow_up_reminders(account_id, thread_id);
CREATE INDEX idx_notification_vips ON notification_vips(account_id, email_address);
CREATE INDEX idx_unsub_account ON unsubscribe_actions(account_id, status);
CREATE INDEX idx_bundle_rules_account ON bundle_rules(account_id);
CREATE INDEX idx_bundled_held ON bundled_threads(held_until);
CREATE INDEX idx_send_as_account ON send_as_aliases(account_id);
CREATE INDEX idx_smart_folders_account ON smart_folders(account_id);
CREATE INDEX idx_threads_muted ON threads(account_id, is_muted);
CREATE INDEX idx_quick_steps_account ON quick_steps(account_id);
CREATE INDEX idx_messages_imap_uid ON messages(account_id, imap_folder, imap_uid);
CREATE INDEX idx_messages_message_id ON messages(message_id_header);
CREATE INDEX idx_pending_ops_status ON pending_operations(status, next_retry_at);
CREATE INDEX idx_pending_ops_resource ON pending_operations(account_id, resource_id);
CREATE INDEX idx_tasks_account ON tasks(account_id);
CREATE INDEX idx_tasks_completed_due ON tasks(is_completed, due_date);
CREATE INDEX idx_tasks_parent ON tasks(parent_id);
CREATE INDEX idx_tasks_thread ON tasks(thread_account_id, thread_id);
CREATE INDEX idx_tasks_due ON tasks(due_date);
CREATE INDEX idx_tasks_sort ON tasks(sort_order);
CREATE INDEX idx_calendars_account ON calendars(account_id);
CREATE INDEX idx_cal_events_calendar ON calendar_events(calendar_id);
CREATE INDEX idx_smart_label_rules_account ON smart_label_rules(account_id);
CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, subject, from_name, from_address, body_text, snippet)
        VALUES (new.rowid, new.subject, new.from_name, new.from_address, new.body_text, new.snippet);
      END;
CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_address, body_text, snippet)
        VALUES ('delete', old.rowid, old.subject, old.from_name, old.from_address, old.body_text, old.snippet);
      END;
CREATE TRIGGER messages_au AFTER UPDATE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_address, body_text, snippet)
        VALUES ('delete', old.rowid, old.subject, old.from_name, old.from_address, old.body_text, old.snippet);
        INSERT INTO messages_fts(rowid, subject, from_name, from_address, body_text, snippet)
        VALUES (new.rowid, new.subject, new.from_name, new.from_address, new.body_text, new.snippet);
      END;
CREATE TRIGGER data_file_labels_insert AFTER INSERT ON labels
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'labels', json_array(NEW.account_id, NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_labels_update AFTER UPDATE ON labels
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'labels', json_array(NEW.account_id, NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_labels_delete AFTER DELETE ON labels
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'labels', json_array(OLD.account_id, OLD.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_threads_insert AFTER INSERT ON threads
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'threads', json_array(NEW.account_id, NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_threads_update AFTER UPDATE ON threads
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'threads', json_array(NEW.account_id, NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_threads_delete AFTER DELETE ON threads
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'threads', json_array(OLD.account_id, OLD.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_messages_insert AFTER INSERT ON messages
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'messages', json_array(NEW.account_id, NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_messages_update AFTER UPDATE ON messages
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'messages', json_array(NEW.account_id, NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_messages_delete AFTER DELETE ON messages
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'messages', json_array(OLD.account_id, OLD.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_attachments_insert AFTER INSERT ON attachments
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'attachments', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_attachments_update AFTER UPDATE ON attachments
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'attachments', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_attachments_delete AFTER DELETE ON attachments
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'attachments', json_array(OLD.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_thread_labels_insert AFTER INSERT ON thread_labels
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'thread_labels', json_array(NEW.account_id, NEW.thread_id, NEW.label_id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_thread_labels_update AFTER UPDATE ON thread_labels
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'thread_labels', json_array(NEW.account_id, NEW.thread_id, NEW.label_id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_thread_labels_delete AFTER DELETE ON thread_labels
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'thread_labels', json_array(OLD.account_id, OLD.thread_id, OLD.label_id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_thread_categories_insert AFTER INSERT ON thread_categories
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'thread_categories', json_array(NEW.account_id, NEW.thread_id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_thread_categories_update AFTER UPDATE ON thread_categories
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'thread_categories', json_array(NEW.account_id, NEW.thread_id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_thread_categories_delete AFTER DELETE ON thread_categories
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'thread_categories', json_array(OLD.account_id, OLD.thread_id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_folder_sync_state_insert AFTER INSERT ON folder_sync_state
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'folder_sync_state', json_array(NEW.account_id, NEW.folder_path)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_folder_sync_state_update AFTER UPDATE ON folder_sync_state
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'folder_sync_state', json_array(NEW.account_id, NEW.folder_path)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_folder_sync_state_delete AFTER DELETE ON folder_sync_state
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'folder_sync_state', json_array(OLD.account_id, OLD.folder_path)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_pop3_uidls_insert AFTER INSERT ON pop3_uidls
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'pop3_uidls', json_array(NEW.account_id, NEW.uidl)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_pop3_uidls_update AFTER UPDATE ON pop3_uidls
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'pop3_uidls', json_array(NEW.account_id, NEW.uidl)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_pop3_uidls_delete AFTER DELETE ON pop3_uidls
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'pop3_uidls', json_array(OLD.account_id, OLD.uidl)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_filter_rules_insert AFTER INSERT ON filter_rules
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'filter_rules', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_filter_rules_update AFTER UPDATE ON filter_rules
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'filter_rules', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_filter_rules_delete AFTER DELETE ON filter_rules
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'filter_rules', json_array(OLD.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_signatures_insert AFTER INSERT ON signatures
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'signatures', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_signatures_update AFTER UPDATE ON signatures
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'signatures', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_signatures_delete AFTER DELETE ON signatures
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'signatures', json_array(OLD.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_templates_insert AFTER INSERT ON templates
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'templates', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_templates_update AFTER UPDATE ON templates
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'templates', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_templates_delete AFTER DELETE ON templates
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'templates', json_array(OLD.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_smart_folders_insert AFTER INSERT ON smart_folders
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'smart_folders', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_smart_folders_update AFTER UPDATE ON smart_folders
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'smart_folders', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_smart_folders_delete AFTER DELETE ON smart_folders
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'smart_folders', json_array(OLD.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_quick_steps_insert AFTER INSERT ON quick_steps
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'quick_steps', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_quick_steps_update AFTER UPDATE ON quick_steps
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'quick_steps', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_quick_steps_delete AFTER DELETE ON quick_steps
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'quick_steps', json_array(OLD.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_tasks_insert AFTER INSERT ON tasks
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'tasks', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_tasks_update AFTER UPDATE ON tasks
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT NEW.account_id, 'tasks', json_array(NEW.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND data_file_id IS NOT NULL);
          END;
CREATE TRIGGER data_file_tasks_delete AFTER DELETE ON tasks
          BEGIN
            INSERT INTO data_file_changes (account_id, table_name, row_key)
            SELECT OLD.account_id, 'tasks', json_array(OLD.id)
            WHERE EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND data_file_id IS NOT NULL);
          END;
