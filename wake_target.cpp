#include <chrono>
#include <iostream>
#include <string>
#include <thread>

#include <sys/syscall.h>
#include <unistd.h>

int main()
{
    const long tid = syscall(SYS_gettid);
    std::cout << "target_tid=" << tid << std::endl;

    std::string line;
    if (!std::getline(std::cin, line))
        return 1;

    syscall(SYS_getpid);
    for (int i = 0; i < 200; ++i)
        std::this_thread::sleep_for(std::chrono::milliseconds(20));

    std::cout << "done\n";
    return 0;
}
