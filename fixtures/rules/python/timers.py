import asyncio
import time
import time as clock
from time import sleep as nap

import trio


def wait_a_bit():
    time.sleep(1)
    clock.sleep(1)
    nap(1)


async def wait_async():
    await asyncio.sleep(0.5)
    await trio.sleep(0.5)
