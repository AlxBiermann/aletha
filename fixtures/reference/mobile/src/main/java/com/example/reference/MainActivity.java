package com.example.reference;

import android.app.Activity;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.util.Log;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.TextView;
import java.util.ArrayList;

public final class MainActivity extends Activity {
    private static final String DARK_MODE = "dark-mode";
    private static final String COUNT = "count";
    private static final String TODOS = "todos";

    private SharedPreferences settings;
    private int count;
    private ArrayList<String> todos = new ArrayList<>();

    @Override
    protected void onCreate(Bundle state) {
        settings = getPreferences(MODE_PRIVATE);
        boolean dark = settings.getBoolean(DARK_MODE, false);
        setTheme(dark ? R.style.Dark : R.style.Light);
        super.onCreate(state);
        setContentView(R.layout.main);
        if (state != null) {
            count = state.getInt(COUNT);
            todos = state.getStringArrayList(TODOS);
        }
        showCounter();
        showTodos();
        showDarkMode(dark);
        Log.i("ReferenceApp", "reference app ready");
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putInt(COUNT, count);
        state.putStringArrayList(TODOS, todos);
    }

    private void showCounter() {
        Button counter = findViewById(R.id.counter);
        counter.setText(getString(R.string.count, count));
        counter.setOnClickListener(
                view -> {
                    count += 1;
                    counter.setText(getString(R.string.count, count));
                });
    }

    private void showTodos() {
        EditText input = findViewById(R.id.new_todo);
        findViewById(R.id.add).setOnClickListener(view -> add(input));
        input.setOnEditorActionListener(
                (view, action, event) -> {
                    // A keyboard with keys sends Enter twice, down and up.
                    if (event == null || event.getAction() == KeyEvent.ACTION_DOWN) {
                        add(input);
                    }
                    return true;
                });
        todos.forEach(this::show);
    }

    private void add(EditText input) {
        String todo = input.getText().toString().strip();
        findViewById(R.id.empty_todo).setVisibility(todo.isEmpty() ? View.VISIBLE : View.GONE);
        if (todo.isEmpty()) {
            return;
        }
        todos.add(todo);
        show(todo);
        input.getText().clear();
    }

    private void show(String todo) {
        TextView item = new TextView(this, null, 0, android.R.style.TextAppearance_Material_Body1);
        item.setText(todo);
        ViewGroup list = findViewById(R.id.todos);
        list.addView(item);
    }

    private void showDarkMode(boolean dark) {
        CheckBox box = findViewById(R.id.dark_mode);
        box.setChecked(dark);
        box.setOnClickListener(
                view -> {
                    settings.edit().putBoolean(DARK_MODE, box.isChecked()).apply();
                    recreate();
                });
    }
}
