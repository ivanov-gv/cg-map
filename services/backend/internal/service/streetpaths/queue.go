package streetpaths

import "github.com/samber/lo"

type queueItem struct {
	node           int
	distanceMetres float64
}

type priorityQueue []queueItem

func (queue priorityQueue) Len() int {
	return len(queue)
}

func (queue priorityQueue) Less(left, right int) bool {
	return queue[left].distanceMetres < queue[right].distanceMetres
}

func (queue priorityQueue) Swap(left, right int) {
	queue[left], queue[right] = queue[right], queue[left]
}

func (queue *priorityQueue) Push(value any) {
	*queue = append(*queue, value.(queueItem))
}

func (queue *priorityQueue) Pop() any {
	last, _ := lo.Last(*queue)
	*queue = (*queue)[:len(*queue)-1]
	return last
}
