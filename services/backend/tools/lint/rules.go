//go:build ruleguard

package gorules

import "github.com/quasilyte/go-ruleguard/dsl"

func lastElement(m dsl.Matcher) {
	m.Match(`$x[len($x)-1]`).
		Where(!m.File().Name.Matches(`_test\.go$`)).
		Report(`use lo.Last instead of $$`)
}

func magicIndex(m dsl.Matcher) {
	m.Match(`$x[$i]`).
		Where(!m.File().Name.Matches(`_test\.go$`) && m["i"].Node.Is("BasicLit") && !m["x"].Type.Is("map[$k]$v")).
		Report(`magic index $$: use lo.First or a named value`)
}

func counterLoop(m dsl.Matcher) {
	m.Match(
		`for $i := $a; $i < $b; $i++ { $*_ }`,
		`for $i := $a; $i <= $b; $i++ { $*_ }`,
	).
		Where(!m.File().Name.Matches(`_test\.go$`)).
		Report(`use a range loop`)
}
