#include <chrono>
#include <thread>
#include <iostream>

int main()
{
    for (int i = 0; i < 200; ++i)
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    std::cout << "done\n";
}
