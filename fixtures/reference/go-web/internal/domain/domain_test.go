package domain

import "testing"

func TestCurrentHealthIsOK(t *testing.T) {
	if !CurrentHealth().OK {
		t.Fatal("expected a healthy app")
	}
}

func TestNewTodoTrimsTheInput(t *testing.T) {
	if todo, problem := NewTodo("  Buy milk \n"); todo != "Buy milk" || problem != "" {
		t.Fatalf("got %q, %q", todo, problem)
	}
}

func TestNewTodoRefusesAnEmptyInputWithTheMessageThePageShows(t *testing.T) {
	if todo, problem := NewTodo(" \t"); todo != "" || problem != "Enter a todo first" {
		t.Fatalf("got %q, %q", todo, problem)
	}
}
